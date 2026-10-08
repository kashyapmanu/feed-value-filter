# Extension interface spec

Manifest V3, plain ES modules, no build step, no dependencies.

## chrome.storage.local keys
meshKey (string), model (string, default "typesafe/jev-1.13"), enabled (bool, default true), useNano (bool, default true)

MeshAPI Jev requests use POST /v1/evaluate (one item per request), not the chat completions endpoint.

## Audit DB (IndexedDB), module src/audit.js, ES module exports (all async)
DB name "audit", version 1, object store "records" {keyPath:"id", autoIncrement:true}, indexes "ts" and "key" (key = `${platform}:${itemId}`, non-unique).
Record: {id, ts:number(ms), platform:"youtube"|"reddit"|"x", itemId:string, url:string, text:string, source:string, verdict:"hide", reason:string, model:string, shown:boolean, shownTs:number|null}
- addRecord(rec) -> id            (fills shown=false, shownTs=null)
- markShown(platform, itemId) -> void   (sets shown=true, shownTs=now on the latest record with that key)
- listRecords({limit=500, platform=null}) -> record[]   (newest first)
- clearRecords() -> void
- exportJSON() -> string          (pretty JSON array of all records)

## Messages (chrome.runtime.sendMessage, content -> background)
{type:"classify", items:[{id,platform,text,extra,url}]} -> {ok:true, verdicts:{[id]:{verdict,reason}}, model} | {ok:false, error}
{type:"shown", platform, itemId} -> {ok:true}
{type:"openAudit"} -> {ok:true}
