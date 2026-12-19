"""Generate *suggestions*, not certified status or shipping assignments, by strict matching."""
import re,hashlib,subprocess,sys,os
os.chdir(sys.argv[1])
import collections,json
from pathlib import Path
def read(stem):return json.loads(Path(stem+'.json').read_text())
def write(stem,value):Path(stem+'.json').write_text(json.dumps(value,ensure_ascii=False,indent=1)+'\n')
municipalities={m['ge'].replace(' ',''):m['id'] for m in read('municipality')}
raw={r['id']:r for r in read('settlements')}
norm=read('normalized')
by_key=collections.defaultdict(list)
by_area=collections.defaultdict(list)
for r in norm:
 m=raw[r['sourceId']]['municipalityId']
 by_key[(m,r['name'],r['kind'])].append(r)
 by_area[m].append(r)
assert hashlib.sha256(Path('rda_doc').read_bytes()).hexdigest() == '7bb7919774960cca489421e081f4100f6c9aef0f4b0120d18b4cba598e223cde'
text=subprocess.check_output(['pdftotext','-layout','rda_doc','-']).decode()
main=text.split("საქართველოს მთავრობის 2016 წლის 1 ივლისის დადგენილება")[0]
rows=[]
for line in main.splitlines():
 line=' '.join(line.split())
 if header:=re.fullmatch(r'(\d+) (.+ მუნიციპალიტეტი.*)',line):
  rows.append(list(header.groups()))
 elif row:=re.fullmatch(r'(\d+\.\d+) (.+) (ქალაქი|სოფელი|დაბა)(.*)',line):
  key,name,kind,unit=row.groups()
  rows.append([key,'',name,kind,unit.strip()])
 elif re.match(r'\d+\.\d+',line):raise ValueError(line)
assert len(rows)==1085, len(rows)
sections={}; whole={}; names=[];ids={};excluded=[];errors=[]
def use(row,section,match):
 if row.get('ambiguous'):
  excluded.append(row['sourceId']);return
 assert row['sourceId'] not in ids
 ids[row['sourceId']]={**row,'section':section,'match':match}
for r in rows:
 if not any(r) or r[0]=='35': continue
 if r[0].isdigit():
  m=r[1].split('მუნიციპალიტეტის ადმინისტრაციულ')[0].strip()+' მუნიციპალიტეტი' if 'მუნიციპალიტეტის ადმინისტრაციულ' in r[1] else r[1]
  mid=municipalities[m.replace(' ','')]
  sections[r[0]]=mid
  if 'ყველა დასახლება' in r[1]:
   whole[r[0]]=mid
   for row in by_area[mid]:use(row,r[0],'all')
  continue
 pos,_,name,kind,info=r
 assert kind.split()[0] in ('სოფელი','ქალაქი','დაბა')
 names.append((pos,name,kind.split()[0],info))
# 2024 amendment 265, article 1 (Sachkhere).
names.append(('4.17','დურევი','სოფელი',''))
assert len(names)==1042
assert len(sections)==44
assert len(whole)==11
namekeys=collections.Counter((sections[pos.split('.')[0]],name,kind) for pos,name,kind,info in names)
for pos,name,kind,info in names:
 mid=sections[pos.split('.')[0]]
 k=mid,name,kind
 hits=by_key[k]
 if len(hits)==1 and namekeys[k]==1:
  use(hits[0],pos,'exact')
 else:
  errors.append(dict(section=pos,area=by_area[mid][0]['area'],name=name,kind=kind,unit=info,possible=hits))
write('matches',list(ids.values()))
write('ids',sorted(ids))
write('misses',errors)
write('ambiguous',excluded)
# Strict hints for human review, never a pricing signal or an identity claim.
flags=collections.defaultdict(list)
for err in errors:
 mid=sections[err['section'].split('.')[0]]
 token=err['name'].split('(')[0].replace(' ','')
 candidates=[r for r in by_area[mid] if r['kind']==err['kind'] and r['name'].replace(' ','')==token and not r.get('ambiguous')]
 if not candidates and not err['possible']:
  candidates=[r for r in norm if r['kind']==err['kind'] and r['name']==err['name'] and r['area']!=err['area'] and not r.get('ambiguous')]
 for r in candidates:
  flags[r['sourceId']].append({'section':err['section'],'name':err['name'],'area':err['area'],'match':('area mismatch' if r['area']!=err['area'] else 'not unique' if err['possible'] else 'parenthetical' if '(' in err['name'] else 'spacing')})
write('review',sorted(flags))
write('reasons',flags)
keyById={r['sourceId']:r['id'] for r in norm}
assert all(not r.get('ambiguous') for r in norm if r['sourceId'] in flags)
assert len({pos for pos,*_ in names})==len(names)
suggestions=sorted(keyById[i] for i in ids.keys()-flags.keys())
review=sorted(keyById[i] for i in flags)
assert len(suggestions)==1767 and len(review)==22
assert not set(suggestions)&set(review)
write('zone-uplands',dict(mountain=suggestions, review=[keyById[n] for n in sorted(flags)]))
