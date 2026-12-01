# Development only: pretends to be SimLab Broadcast on PC9 (polls commands, reports status every 0.5 s)
import json, time, urllib.request
import sys
B=(sys.argv[1] if len(sys.argv)>1 else 'http://localhost:8780').rstrip('/')
def call(m,p,b=None):
    r=urllib.request.Request(B+p,method=m,data=json.dumps(b).encode() if b is not None else None,headers={'Content-Type':'application/json'})
    return json.load(urllib.request.urlopen(r, timeout=3))
cams=[("track","TV CAM"),("chase","CHASE"),("bonnet","BONNET"),("chase2","CHASE 2"),("bumper","BUMPER"),("heli","HELI"),("cockpit","COCKPIT")]
st={"app":"broadcast","version":"0.7.0","source":"demo","session":"race","session_title":"RACE","locked":False,
    "director":{"mode":"auto","active":True,"car":0,"driver":"","camera":"chase","camera_label":"CHASE","reason":"battle","auto_director":True,"min_shot":10,"auto_return":10,"hand_camera":"track"},
    "overlays":[],"results":{"visible":False},"last_command":0}
after=None
while True:
    try:
        seats=call('GET','/api/status')['seats']
        on=[s for s in seats if s['code']]
        drivers=[{"pos":i+1,"car":i,"name":s['display'],"code":s['code'],"seat":s['seat'],"value":"LEADER" if i==0 else "+%.1f"%(i*0.8),"value_kind":"gap","dnf":False,"offline":False,"on_air":False} for i,s in enumerate(on)]
        poll=call('GET','/api/bc/poll?since=0&after=%s'%(after if after is not None else ''))
        if after is None: after=poll['last_cmd']
        for c in poll['commands']:
            after=max(after,c['id']); st['last_command']=c['id']; d=st['director']
            if c['action']=='driver': d.update(mode='manual',car=c['car'],reason='manual')
            elif c['action']=='auto': d.update(mode='auto',reason='battle')
            elif c['action']=='camera':
                d.update(mode='manual',camera=c['camera'],camera_label=dict(cams)[c['camera']])
            elif c['action']=='next_camera':
                i=[x for x,_ in cams].index(d['camera']); n=cams[(i+1)%7]; d.update(mode='manual',camera=n[0],camera_label=n[1])
        d=st['director']
        if drivers and not any(x['car']==d['car'] for x in drivers): d['car']=drivers[0]['car']
        for x in drivers: x['on_air']=(x['car']==d['car'])
        d['driver']=next((x['name'] for x in drivers if x['on_air']),'')
        st['drivers']=drivers; st['driver_count']=len(drivers)
        st['cameras']=[{"id":i,"label":l,"auto":True,"hand":i=="track","on_air":i==d['camera']} for i,l in cams]
        call('POST','/api/bc/status',st)
    except Exception as e: print('err',e)
    time.sleep(0.5)
