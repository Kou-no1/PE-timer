// Activity data and pure validation; no timers, storage or DOM dependencies.
export const lessonPlans = {
  "lesson45": {
    "title": "45分の体育",
    "steps": [
      {
        "name": "準備運動",
        "seconds": 300
      },
      {
        "name": "めあて・説明",
        "seconds": 300
      },
      {
        "name": "主運動",
        "seconds": 1800
      },
      {
        "name": "整理運動・振り返り",
        "seconds": 300
      }
    ]
  },
  "rope20": {
    "title": "20分のなわとび",
    "steps": [
      {
        "name": "準備運動",
        "seconds": 180
      },
      {
        "name": "短縄練習",
        "seconds": 300
      },
      {
        "name": "休憩",
        "seconds": 120
      },
      {
        "name": "長縄練習",
        "seconds": 300
      },
      {
        "name": "整理運動・振り返り",
        "seconds": 300
      }
    ]
  },
  "short10": {
    "title": "10分の短時間活動",
    "steps": [
      {
        "name": "準備",
        "seconds": 120
      },
      {
        "name": "活動",
        "seconds": 360
      },
      {
        "name": "整理・振り返り",
        "seconds": 120
      }
    ]
  }
};
export function cleanNames(raw){return (Array.isArray(raw)?raw:[]).slice(0,99).map(v=>typeof v==="string"?v.trim().slice(0,24):"");}
export function validLesson(raw){
 if(!Array.isArray(raw)||raw.length<2||raw.length>6)return null;
 const steps=raw.map(step=>({name:typeof step?.name==="string"?step.name.trim().slice(0,24):"",seconds:step?.seconds}));
 return steps.every(step=>step.name&&Number.isInteger(step.seconds)&&step.seconds>=1&&step.seconds<=7200)?steps:null;
}
export function intervalActivity(names,set,sets,phase){
 const name=i=>names[i-1]||"活動 "+i;
 if(phase==="prep")return {current:"準備",next:name(1)};
 if(phase==="rest"||phase==="change")return {current:phase==="change"?"交代":"休憩",next:set<sets?name(set+1):""};
 return {current:name(set),next:set<sets?name(set+1):""};
}
