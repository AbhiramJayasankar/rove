import { describe, expect, it, vi } from "vitest";
import { ExtensionStore } from "../../extension-src/store";
import type { RunRecord } from "../../shared/types";

const run = (id: string, data: any = {}): RunRecord => ({
  id, prompt:"fixture", status:"completed", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z",
  events:[{id:1,time:"2026-01-01T00:00:00Z",type:"screenshot",data}]
});
describe("history write recovery", () => {
  it("does not publish metadata when encoding throws", () => {
    const store = new ExtensionStore();
    expect(() => store.saveRun(run("bad",{dataUrl:"data:image/png;base64,!"}))).toThrow();
    expect(store.hasRun("bad")).toBe(false);
  });
  it("a failed transaction does not poison future reads or writes", async()=>{
    const store = new ExtensionStore();
    let fail = true;
    const db = { transaction: vi.fn((_stores:unknown, mode?:string)=>{
      if(mode === "readwrite") {
        const tx:any = {objectStore:()=>({put:vi.fn()}),error:new Error("fixture aborted")};
        const abort=fail; fail=false;
        queueMicrotask(()=>abort?tx.onabort():tx.oncomplete());
        return tx;
      }
      return {objectStore:()=>({getAll:()=>{const req:any={result:[]};queueMicrotask(()=>req.onsuccess());return req;}})};
    })};
    (store as any).db=db;
    store.saveRun(run("bad"));
    await expect(store.flush()).rejects.toThrow("fixture aborted");
    expect(store.hasRun("bad")).toBe(false);
    await expect(store.getRun("bad")).resolves.toBeUndefined();
    store.saveRun(run("good"));
    await expect(store.flush()).resolves.toBeUndefined();
    expect(store.hasRun("good")).toBe(true);
  });
});


it("finishes image migration with a corrupt legacy record and does not scan again", async()=>{
  const store=new ExtensionStore(), saved:Record<string,unknown>={};
  vi.stubGlobal("chrome",{storage:{local:{get:async()=>({...saved}),set:async(x:any)=>Object.assign(saved,x)}}});
  vi.stubGlobal("IDBKeyRange",{lowerBound:(x:any)=>x});
  const rows=[{runId:"a",id:1,time:"",type:"screenshot",data:{dataUrl:"data:image/png;base64,!"}},{runId:"a",id:2,time:"",type:"screenshot",data:{dataUrl:"data:image/png;base64,YQ=="}}];
  const put=vi.fn();const transaction=vi.fn(()=>{
    const tx:any={objectStore:(name:string)=>name==="images"?{put}:{openCursor:()=>{
      const req:any={};let i=0;
      const next=()=>{try{
        if(i>=rows.length){req.result=null;req.onsuccess();queueMicrotask(()=>tx.oncomplete());return;}
        req.result={key:["a",i+1],value:rows[i],update:vi.fn(),continue:()=>{i++;queueMicrotask(next);}};
        req.onsuccess();
      }catch(error){tx.error=error;tx.onabort();}};
      queueMicrotask(next);return req;
    }}};
    return tx;
  });
  (store as any).db={transaction};
  try {
    const outcome=await Promise.race([store.migrateImages(20).then(()=>"done",()=>"failed"),new Promise(r=>setTimeout(()=>r("hung"),100))]);
    expect(outcome).toBe("done");expect(put).toHaveBeenCalledTimes(1);
    await store.migrateImages();expect(transaction).toHaveBeenCalledTimes(1);
  } finally {vi.unstubAllGlobals();}
});


it("reads export images without opening every image transaction at once",async()=>{
  const store=new ExtensionStore();let concurrent=0,peak=0;
  vi.spyOn(store,"image").mockImplementation(async()=>{peak=Math.max(peak,++concurrent);await new Promise(r=>setTimeout(r,5));concurrent--;return "data:image/png;base64,YQ==";});
  const fixture=run("export");
  fixture.events=Array.from({length:20},(_,i)=>({id:i+1,type:"screenshot",time:"",data:{image:true}}));
  const full=await store.withImages(fixture,fixture.events.map(e=>e.id));
  expect(full.events.every(e=>e.data.dataUrl)).toBe(true);
  expect(peak).toBe(1);
});


it("streams the same exported JSON with one image read per event", async()=>{
  const {exportJsonParts}=await import("../../extension-src/store");
  const fixture=run("export",{image:true});
  const chunks:string[]=[];
  for await(const part of exportJsonParts(fixture,async()=>"data:image/png;base64,YQ=="))chunks.push(part);
  expect(chunks.length).toBeGreaterThan(2);
  expect(JSON.parse(chunks.join("")).events[0].data).toEqual({dataUrl:"data:image/png;base64,YQ=="});
});

