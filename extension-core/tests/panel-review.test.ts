import { afterEach, describe, expect, it, vi } from "vitest";
import { evictRunEvents, mergeRunRecord, overlayTabChats, scanTabShots } from "../../src/events";
import { measuredTraceHeight, stepsOf } from "../../src/ExecutionLog";
import type { RunRecord, RunEvent } from "../../shared/types";
const event = (id:number,type:RunEvent["type"],data:any={}):RunEvent=>({id,type,data,time:new Date(id*1000).toISOString()});
const run = (events:RunEvent[], revision=0, status:RunRecord["status"]="running", updatedAt="2026-01-01T00:00:01Z"):RunRecord=>({id:"one",prompt:"fixture",revision,status,createdAt:"2026-01-01T00:00:00Z",updatedAt,events});
afterEach(()=>vi.unstubAllGlobals());
describe("panel state regressions",()=>{
  it("rescans screenshot events after a revision even if IDs decrease",()=>{
    const cursor=new Map(), shots=new Map();
    scanTabShots([run([event(450,"screenshot",{tabId:7}),event(500,"status")])],cursor,shots);
    scanTabShots([run([event(50,"screenshot",{tabId:7})],1)],cursor,shots);
    expect(shots.get(7).eventId).toBe(50);
  });
  it("keeps a pending tab selection over an earlier broadcast",()=>{
    expect(overlayTabChats({"1":"old","2":"other"},new Map([["1","new"]]))).toEqual({"1":"new","2":"other"});
  });
  it("never caches height zero while hidden",()=>expect(measuredTraceHeight(0,48)).toBe(48));
  it("remembers the last event when unloading history",()=>expect(evictRunEvents(run([event(500,"status")])).lastEventId).toBe(500));
  it("accepts newer metadata without new events",()=>expect(mergeRunRecord(run([event(105,"status")]),run([],0,"completed","2026-01-01T00:00:02Z")).status).toBe("completed"));
  it("pairs results with the correct step when call ids repeat",()=>{
    const events=[event(1,"model_request",{step:1}),event(2,"tool_call",{callId:"same"}),event(3,"tool_result",{callId:"same",result:"first"}),event(4,"model_request",{step:2}),event(5,"tool_call",{callId:"same"}),event(6,"tool_result",{callId:"same",error:"second"})];
    expect(stepsOf(events,[])[0].calls[0].result?.id).toBe(3);
  });
  it("keeps a newer tab activation over a slow initial query",async()=>{
    vi.resetModules();
    let activated!:(info:any)=>void,resolve!:(tabs:any[])=>void;
    vi.stubGlobal("chrome",{tabs:{getCurrent:async()=>undefined,onActivated:{addListener:(f:any)=>activated=f},query:()=>new Promise(r=>resolve=r)},windows:{getCurrent:async()=>({id:1})}});
    const {locate,homeTabSnapshot}=await import("../../src/homeTab");
    const locating=locate();
    await vi.waitFor(()=>expect(resolve).toBeDefined());
    activated({windowId:1,tabId:8});resolve([{id:7}]);
    await locating; expect(homeTabSnapshot().tabId).toBe(8);
  });
});


it("retargets when a previously unloaded chat loads, without overriding a manual pick",async()=>{
  const {chatTabChange}=await import("../../src/homeTab");
  const before={runId:"a",homeTab:2,loaded:false}, next={...before,loaded:true};
  const isOpen=(id:number|null|undefined)=>id===2||id===5;
  expect(chatTabChange(before,next,5,false,isOpen)).toMatchObject({change:true,tabId:5});
  expect(chatTabChange(before,next,5,true,isOpen).change).toBe(false);
});

