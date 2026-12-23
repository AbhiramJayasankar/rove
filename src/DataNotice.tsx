import { useEffect, useState } from "react";
import { Route } from "lucide-react";
import { useT } from "./i18n";

const KEY = "dataNoticeAgreed";
export const PRIVACY_URL = "https://github.com/AbhiramJayasankar/rove/blob/main/PRIVACY.md";

/** Whether the user has agreed to what Rove sends; undefined until it is known. */
export function useDataNotice() {
  const [agreed, setAgreed] = useState<boolean>();
  useEffect(() => {
    void chrome.storage.local.get(KEY).then((saved) => setAgreed(!!saved[KEY]), () => setAgreed(false));
  }, []);
  const agree = () => {
    setAgreed(true);
    void chrome.storage.local.set({ [KEY]: new Date().toISOString() });
  };
  return { agreed, agree };
}

/** The first thing a new user sees, before a model can be connected: what leaves the browser, and where it goes. */
export default function DataNotice({ onAgree }: { onAgree: () => void }) {
  const t = useT();
  return (
    <main className="data-notice">
      <div className="data-notice-brand"><Route size={20} aria-hidden="true" /><span>Rove</span></div>
      <h1>{t("What Rove sends")}</h1>
      <p>{t("Rove works in your tabs with an AI model you choose. For the tasks you give it, it has to send some of what it sees.")}</p>
      <dl>
        <dt>{t("To your model’s service")}</dt>
        <dd>{t("Your messages and files, and the text, addresses and screenshots of the pages a task works on. That can include personal things on those pages. The titles and addresses of your other open tabs can be sent too.")}</dd>
        <dt>{t("To search and voice services, when you use them")}</dt>
        <dd>{t("Search terms, or what you say into the microphone.")}</dd>
        <dt>{t("To Rove’s developer")}</dt>
        <dd>{t("Nothing. Rove has no server. Your keys, settings and chats are kept in this Chrome profile.")}</dd>
      </dl>
      <button type="button" className="setup-model" onClick={onAgree}>{t("Agree and continue")}</button>
      <a href={PRIVACY_URL} target="_blank" rel="noreferrer">{t("Read the privacy policy")}</a>
    </main>
  );
}
