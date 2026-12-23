import { describe, expect, it } from "vitest";
import { calendarMonths, dateForm, isoDate, readDates, readMonths, showsDate, turners } from "../../extension-src/dates.js";

const feb27 = { y: 2027, m: 2, d: 27 }, mar4 = { y: 2027, m: 3, d: 4 };
const texts = (text: string, langs: string | string[], order?: string) => readDates(text, langs, order);

describe("the month a calendar's heading names", () => {
  it.each([
    ["February 2027", "en", 2027, 2], ["FEB 2027", "en", 2027, 2], ["Sept 2027", "en", 2027, 9], ["‹ February 2027 ›", "en", 2027, 2], ["2027 March", "en", 2027, 3],
    ["Februar 2027", "de", 2027, 2], ["März 2027", "de", 2027, 3], ["februari 2027", "nl", 2027, 2], ["février 2027", "fr", 2027, 2], ["febrero de 2027", "es", 2027, 2],
    ["Luty 2027", "pl", 2027, 2], ["Февраль 2027 г.", "ru", 2027, 2], ["2027年2月", "ja", 2027, 2], ["2027년 2월", "ko", 2027, 2],
    ["02/2027", "en", 2027, 2], ["2 2027", "en", 2027, 2], ["2027-02", "en", 2027, 2], ["2027. 2.", "hu", 2027, 2],
    ["February 2027", "de", 2027, 2], // A calendar left in English on a German page.
  ])("%s (%s)", (text, lang, y, m) => expect(readMonths(text, [lang, "en"])).toEqual([{ y, m }]));
  it("reads both months of one heading, over the turn of the year too", () => {
    expect(readMonths("February – March 2027", "en")).toEqual([{ y: 2027, m: 2 }, { y: 2027, m: 3 }]);
    expect(readMonths("Dec 2026 – Jan 2027", "en")).toEqual([{ y: 2026, m: 12 }, { y: 2027, m: 1 }]);
    expect(readMonths("Dec – Jan 2027", "en")).toEqual([{ y: 2026, m: 12 }, { y: 2027, m: 1 }]);
  });
  it.each(["27 February 2027", "February", "2027", "Mo", "Price from 2027", "13/2027", "Open in February 2027 for guests", ""])("not in %j", (text) => expect(readMonths(text, "en")).toEqual([]));
});

describe("the date a field shows", () => {
  it.each([
    ["2027-02-27", "en"], ["27 Feb 2027", "en"], ["Sat, February 27th, 2027", "en"], ["Feb 27, 2027", "en"], ["27.02.2027", "de"], ["Sa., 27. Februar 2027", "de"], ["27/2/27", "en"], ["02/27/2027", "en"],
    ["27 de febrero de 2027", "es"], ["sáb, 27 feb 2027", "es"], ["2027年2月27日", "ja"], ["27 Feb 2027 – 3 Mar 2027", "en"], ["Feb 27 – Mar 3, 2027", "en"], ["27 lutego 2027", "pl"], ["2027/02/27 00:00", "en"],
  ])("%s means 27 February 2027", (text, lang) => expect(showsDate(text, feb27, [lang, "en"])).toMatch(text.startsWith("Feb 27 –") ? /^no year$/ : /^yes$/));
  it.each(["28 Feb 2027", "27 Jan 2027", "27 Feb 2026", "27/01/2027", "", "Pick a date", "2027", "27"])("%j does not", (text) => expect(showsDate(text, feb27, "en")).toBe("no"));
  it("day and month are told apart only when that is known", () => {
    expect(showsDate("03/04/2027", mar4, "en")).toBe("unclear");
    expect(showsDate("04/03/2027", mar4, "en")).toBe("unclear");
    expect(showsDate("04/03/2027", mar4, "en", "dmy")).toBe("yes");
    expect(showsDate("03/04/2027", mar4, "en", "dmy")).toBe("no");
    expect(showsDate("03/04/2027", mar4, "en", "mdy")).toBe("yes");
    expect(showsDate("05/05/2027", { y: 2027, m: 5, d: 5 }, "en")).toBe("yes");
    expect(showsDate("Sat, Feb 27", feb27, "en")).toBe("no year");
  });
  it("a weekday that looks like a month is a weekday", () => expect(texts("mar, 2 feb 2027", "es")).toEqual([{ y: 2027, m: 2, d: 2 }]));
  it("only real days are dates", () => { expect(texts("30/02/2027 31.13.2027", "en")).toEqual([]); expect(isoDate("2027-02-30")!.exists).toBe(false); expect(isoDate("27/02/2027")).toBeUndefined(); });
});

describe("the form a text field asks for", () => {
  it.each([
    ["DD/MM/YYYY", "27/02/2027"], ["MM/DD/YYYY", "02/27/2027"], ["dd.mm.yyyy", "27.02.2027"], ["TT.MM.JJJJ", "27.02.2027"], ["JJ/MM/AAAA", "27/02/2027"], ["GG.AA.YYYY", "27.02.2027"], ["TT.MM.JJ", "27.02.27"],
    ["dd-mm-jjjj", "27-02-2027"], ["дд.мм.гггг", "27.02.2027"], ["yyyy/mm/dd", "2027/02/27"], ["DD MMM YYYY", "27 Feb 2027"], ["Date (MM/DD/YYYY)", "02/27/2027"], ["d/m/yyyy", "27/2/2027"],
    ["e.g. 31/12/2026", "27/02/2027"], ["12/31/2026", "02/27/2027"], ["____-__-__", "2027-02-27"],
  ])("%s", (hint, text) => expect(dateForm(feb27, ["Date", hint], "", "en")!.text).toBe(text));
  it("comes from a pattern too, when that tells", () => {
    expect(dateForm(feb27, [], "(0[1-9]|[12][0-9]|3[01])/(0[1-9]|1[0-2])/\\d{4}", "en")).toEqual({ order: "dmy", text: "27/02/2027" });
    expect(dateForm(feb27, [], "(0[1-9]|1[0-2])/(0[1-9]|[12][0-9]|3[01])/\\d{4}", "en")).toEqual({ order: "mdy", text: "02/27/2027" });
    expect(dateForm(feb27, [], "\\d{4}-\\d{2}-\\d{2}", "en")!.text).toBe("2027-02-27");
    expect(dateForm(feb27, [], "\\d{2}/\\d{2}/\\d{4}", "en")).toHaveProperty("unclear");
  });
  it("is never guessed", () => {
    for (const hint of ["__/__/____", "01/02/2026"]) expect(dateForm(feb27, [hint], "", "en")).toEqual({ unclear: hint });
    expect(dateForm({ y: 2027, m: 5, d: 5 }, ["__/__/____"], "", "en")!.text).toBe("05/05/2027");
    expect(dateForm(feb27, ["Date", "When do you arrive?", "Pick a date"], "", "en")).toBeNull();
  });
});

describe("reading a calendar", () => {
  const grid = (days: number, x = 0, more: (day: number) => object = () => ({})) => ({ box: { x, y: 40, w: 200, h: 160 }, cells: Array.from({ length: days }, (_, i) => ({ id: i, day: i + 1, ...more(i + 1) })) });
  it("gives each grid its month", () => {
    const month = (text: string, after = 0) => ({ text, after });
    expect(calendarMonths({ grids: [grid(28)], items: [month("‹"), month("February"), month("2027"), month("›")] }, "en")).toEqual([{ y: 2027, m: 2 }]);
    // Both headings first, or each with its grid, or only the first month named.
    for (const items of [[month("Feb 2027"), month("Mar 2027")], [month("Feb 2027"), month("Mar 2027", 1)], [month("Feb 2027")]])
      expect(calendarMonths({ grids: [grid(28), grid(31, 220)], items }, "en")).toEqual([{ y: 2027, m: 2 }, { y: 2027, m: 3 }]);
    // A heading that is ahead of its days does not count yet.
    expect(calendarMonths({ grids: [grid(31)], items: [month("February 2027")] }, "en")).toEqual([undefined]);
    // The days' own dates win over any heading; one that is a day off (UTC) says nothing.
    expect(calendarMonths({ grids: [grid(28, 0, (day) => ({ label: `Choose Saturday, February ${day}, 2027` }))], items: [] }, "en")).toEqual([{ y: 2027, m: 2 }]);
    expect(calendarMonths({ grids: [grid(28, 0, (day) => ({ iso: `2027-02-${String(day - 1).padStart(2, "0")}` }))], items: [month("Feb 2027")] }, "en")).toEqual([{ y: 2027, m: 2 }]);
  });
  it("finds the arrows, and tells years from months", () => {
    const at = (name: string, x: number, cls = "", y = 10) => ({ id: x, name, cls, x, y, w: 20, h: 20 });
    const ways = (controls: object[]) => turners({ grids: [grid(28)], controls }).map(({ id, by, year }: any) => [id, by, !!year]);
    expect(ways([at("Previous month", 0), at("Next month", 180)])).toEqual([[0, -1, false], [180, 1, false]]);
    expect(ways([at("Vorheriger Monat", 0), at("Nächster Monat", 180)])).toEqual([[0, -1, false], [180, 1, false]]);
    expect(ways([at("«", 0), at("‹", 30), at("›", 150), at("»", 180)])).toEqual([[30, -1, false], [150, 1, false], [0, -1, true], [180, 1, true]]);
    expect(ways([at("«", 0), at("»", 180)])).toEqual([[0, -1, false], [180, 1, false]]);
    expect(ways([at("", 0, "flatpickr-prev-month"), at("", 180, "flatpickr-next-month")])).toEqual([[0, -1, false], [180, 1, false]]);
    expect(ways([at("", 0), at("", 180)])).toEqual([[0, -1, false], [180, 1, false]]);
    // The wizard's own Next, under the days.
    expect(ways([at("Next", 100, "", 260), at("Today", 20, "", 260)])).toEqual([]);
  });
});
