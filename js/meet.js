// Pure data helpers for optional rope and meet modes.
export const ropePresets = {
  "short30": {
    "name": "短縄",
    "seconds": 30
  },
  "short60": {
    "name": "短縄",
    "seconds": 60
  },
  "long180": {
    "name": "長縄",
    "seconds": 180
  },
  "long300": {
    "name": "長縄",
    "seconds": 300
  }
};
export const recordLimit = 200;
export function validRope(value,duration){return typeof value==="string"&&Object.prototype.hasOwnProperty.call(ropePresets,value)&&ropePresets[value].seconds===duration?value:"";}
export function recordTime(ms){const cs=Math.floor(ms/10);return Math.floor(cs/6000).toString().padStart(2,"0")+":"+Math.floor(cs/100%60).toString().padStart(2,"0")+"."+String(cs%100).padStart(2,"0");}
export function cleanRecords(raw){if(!Array.isArray(raw))return [];const seen=new Set();return raw.filter(x=>x&&typeof x.id==="string"&&/^[a-zA-Z0-9-]{1,80}$/.test(x.id)&&Number.isFinite(x.elapsedMs)&&x.elapsedMs>=0&&x.elapsedMs<=Number.MAX_SAFE_INTEGER&&typeof x.at==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x.at)&&Number.isFinite(Date.parse(x.at))&&!seen.has(x.id)&&(seen.add(x.id),true)).slice(0,recordLimit).map(x=>({id:x.id,elapsedMs:Math.floor(x.elapsedMs),at:x.at,paused:x.paused===true}));}
export function recordFromSnapshot(s,id,at){if(s?.mode!=="stopwatch"||s.state!=="finished"||s.locked)return null;return cleanRecords([{id,at,elapsedMs:s.elapsedMs,paused:s.pausedBefore}])[0]||null;}
export function recordCsv(records){return "\uFEFF"+["番号,経過秒,表示時間,保存時刻（UTC）,一時停止",...records.map((r,i)=>[i+1,(Math.floor(r.elapsedMs/10)/100).toFixed(2),recordTime(r.elapsedMs),r.at,r.paused?"あり":"なし"].join(","))].join("\r\n")+"\r\n";}
