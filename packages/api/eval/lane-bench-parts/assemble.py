import json,glob,hashlib,sys,collections,os
here=os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0,here)
from reuse_map import M
h=lambda s: hashlib.sha1(s.encode()).hexdigest()
items=[]
for f in sorted(glob.glob(here+"/??.json")):
    for it in json.load(open(f)):
        hd=it.get("headers") or {}
        cx=it.get("context") or {}
        ctx={"relationship":cx.get("relationship"),"auth":cx.get("auth","none"),
             "userStartedThread":bool(cx.get("userStartedThread",False)),
             "userRepliedInThread":bool(cx.get("userRepliedInThread",False))}
        if cx.get("pinnedLane"): ctx["pinnedLane"]=cx["pinnedLane"]
        items.append({"id":it["id"],"lang":it["lang"],"persona":it["persona"],"from":it["from"],"to":it["to"],
          "cc":it.get("cc") or None,"subject":it["subject"],"body":it["body"],"labels":it.get("labels") or [],
          "headers":{"listUnsubscribe":bool(hd.get("listUnsubscribe",False)),"listId":hd.get("listId") or None,
                     "precedence":hd.get("precedence") or None,"autoSubmitted":hd.get("autoSubmitted") or None,
                     "calendarInvite":bool(hd.get("calendarInvite",False))},
          "receivedAt":it["receivedAt"],"context":ctx,"gold":it["gold"],"rule":it["rule"],"mailClass":it["mailClass"],
          "boundary":it.get("boundary") or None,"difficulty":it["difficulty"],"why":it["why"],"source":"new"})
# the 69 committed synthetic items, relabelled by the standard
old=json.load(open(here+"/../judge-eval-set.json"))["items"]
for it in old:
    n=int(it["id"][-3:]); gold,rule,cls,rel=M[n]
    ko=any('\uac00'<=c<='\ud7a3' for c in it["subject"]+it["snippet"])
    items.append({"id":"je-%03d"%n,"lang":"ko" if ko else "en","persona":"founder","from":it["from"],
      "to":"jiwoo@lumibook.example","cc":None,"subject":it["subject"],"body":it["snippet"],"labels":it.get("labels") or [],
      "headers":{"listUnsubscribe":rule in("S1","I5") and n not in (30,),"listId":None,"precedence":None,"autoSubmitted":None,"calendarInvite":False},
      "receivedAt":it["receivedAt"].replace(".000Z","+09:00"),
      "context":{"relationship":rel,"auth":"pass" if rel!="first_contact" else "none","userStartedThread":n in (22,28),"userRepliedInThread":n in (22,28)},
      "gold":gold,"rule":rule,"mailClass":cls,"boundary":None,"difficulty":"medium" if gold in("PUSH","MEETING") or n>=57 else "easy",
      "why":"Rewritten from the committed gate set; "+(it.get("note") or "see the standard's rule "+rule)+".","source":"judge-eval-set:"+it["id"]})
# overrides produced by the blind relabel adjudication
ov=os.path.join(here,"adjudication.json")
drop=set()
if os.path.exists(ov):
    adj=json.load(open(ov))
    by={i["id"]:i for i in items}
    for a in adj:
        if a.get("drop"): drop.add(a["id"]); continue
        for k in ("gold","rule","boundary","mailClass","difficulty","why"):
            if k in a: by[a["id"]][k]=a[k]
        if "context" in a: by[a["id"]]["context"].update(a["context"])
items=[i for i in items if i["id"] not in drop]
groups=collections.defaultdict(list)
for i in items: groups[(i["gold"],i["boundary"])].append(i)
for g,pool in groups.items():
    pool.sort(key=lambda i:h("split:"+i["id"]))
    k=round(len(pool)*0.3)
    for j,i in enumerate(pool): i["split"]="heldout" if j<k else "dev"
items.sort(key=lambda i:h("order:"+i["id"]))
keys=["id","split","lang","persona","from","to","cc","subject","body","labels","headers","receivedAt","context","gold","rule","mailClass","boundary","difficulty","why","source"]
items=[{k:i[k] for k in keys} for i in items]
out={"metadata":{"version":"lane-bench-v1","standard":"1.1","count":len(items),
 "note":"Synthetic, PII-free benchmark for the 5-lane mail judgement. Gold lanes follow docs/judge/lane-standard.md; every item cites the deciding rule. Personas and people are fictional; service brands are used only for automated mail. Each item is judged on arrival (now = receivedAt). split=heldout is never used for prompt or rule tuning. Items with source judge-eval-set:* are the committed gate-set items, relabelled by the standard."},
 "items":items}
json.dump(out,open(here+"/../lane-bench-v1.json","w"),ensure_ascii=False,indent=1)
c=collections.Counter
print(len(items),dict(c(i["gold"] for i in items)),dict(c(i["boundary"] for i in items)),dict(c(i["lang"] for i in items)),dict(c(i["split"] for i in items)))
