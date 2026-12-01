# Development only: fills a test hub with drivers, seats and laps.
#   python dev/simulate.py people      register 12 test drivers, seat 8 of them
#   python dev/simulate.py laps 30     send 30 random laps, as the racing PCs would (POST /api/laps)
# Hub address and PIN: environment variables HUB (default http://localhost:8780) and PIN (default 1234).
import json, random, time, urllib.request, sys, os
B = (os.environ.get('HUB') or 'http://localhost:8780').rstrip('/')
PIN = {'X-PIN': os.environ.get('PIN', '1234'), 'Content-Type': 'application/json'}
def req(m,p,body=None,h=PIN):
    r=urllib.request.Request(B+p,method=m,data=json.dumps(body).encode() if body is not None else None,headers=h)
    try:
        with urllib.request.urlopen(r) as x: return x.status, json.loads(x.read() or b'null')
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read())
names=[('Ahmed Al Mansoori','Dubai'),('Omar Haddad','Abu Dhabi'),('Fatima Al Suwaidi','Sharjah'),('Rashid Al Ketbi','Al Ain'),('Sara Khan','Dubai'),('Khalid Al Nuaimi','Ajman'),('Mariam Al Hammadi','Abu Dhabi'),('Yousef Saleh','Ras Al Khaimah'),('Hamdan Al Mazrouei','Liwa'),('Noura Al Falasi','Dubai'),('Saeed Al Qubaisi','Abu Dhabi'),('Layla Rahman','Fujairah')]
modes=['HOTLAP','TOURNAMENT']
codes=[]
if sys.argv[1:2]==['people']:
    for i,(n,c) in enumerate(names):
        st,r=req('POST','/api/people',{'name':n,'city':c,'phone':'050 %07d'%(1234500+i),'consent':True,'display':(n.split()[0]+' '+n.split()[-1][0]).upper()})
        code=r.get('person',{}).get('code'); codes.append(code)
        print(st, code, req('POST','/api/x/entry',{'code':code,'mode':modes[i%2]})[0])
        if i<8: req('PUT','/api/seats/%d'%(i+1),{'code':code})
if sys.argv[1:2]==['laps']:
    st,ppl=req('GET','/api/people')
    seat={p['code']:p['seat'] for p in ppl['people']}
    n=int(sys.argv[2]) if len(sys.argv)>2 else 30
    laps=[]
    for k in range(n):
        p=random.choice(ppl['people'])
        laps.append({'client_id':'sim-%d-%d'%(time.time()*1000,k),'session':random.choice(['practice','practice','qualify']),'pc':seat[p['code']] or 1,'code':p['code'],'name':p['display'],'lap':k+1,'ms':random.randint(84000,95000),'pit':k%9==0,'in_server':True,'track':'liwa_dunes','car':'ferrari_296_gt3'})
    print(req('POST','/api/laps',{'laps':laps},{'Content-Type':'application/json'}))
