"""Normalize ComCom's public non-geometry settlement gazetteer for 11 configured storefront regions.
Source: https://address.comcom.ge/api/v1/{settlements,municipality,region} collected 2026-12-16.
No postal, road, service coverage or tariff information supplied or inferred.
"""
from collections import defaultdict
from pathlib import Path
import sys,json,re
root=Path(sys.argv[1])
def read(file): return json.loads((root / (file+'.json')).read_text(encoding='utf-8'))
areas={72:'თბილისი',1:'ბათუმი',2:'ქედა',31:'ქობულეთი',32:'შუახევი',3:'ხელვაჩაური',4:'ხულო',
    6:'ლანჩხუთი',5:'ჩოხატაური',12:'ქუთაისი',8:'ბაღდათი',16:'ვანი',17:'ზესტაფონი',14:'თერჯოლა',39:'სამტრედია',13:'საჩხერე',
    15:'ტყიბული',40:'წყალტუბო',9:'ჭიათურა',10:'ხარაგაული',11:'ხონი',33:'ახმეტა',35:'გურჯაანი',36:'ლაგოდეხი',37:'საგარეჯო',
    38:'სიღნაღი',42:'ყვარელი',51:'დუშეთი',52:'თიანეთი',53:'ყაზბეგი',21:'ლენტეხი',22:'ონი',20:'ცაგერი',25:'ფოთი',
    23:'აბაშა',18:'მარტვილი',26:'მესტია',27:'სენაკი',24:'ჩხოროწყუ',28:'წალენჯიხა',29:'ხობი',54:'ადიგენი',
    55:'ასპინძა',57:'ახალქალაქი',58:'ბორჯომი',59:'ნინოწმინდა',47:'რუსთავი',43:'ბოლნისი',45:'გარდაბანი',44:'დმანისი',
    48:'თეთრიწყარო',46:'მარნეული',49:'წალკა',61:'კასპი',62:'ქარელი',63:'ხაშური',19:'ამბროლაური',56:'ახალციხე',30:'ზუგდიდი',
    41:'თელავი',50:'მცხეთა',7:'ოზურგეთი',34:'დედოფლისწყარო',60:'გორი'}
regions={row['id']:row['ge'] for row in read('region')}
regions.update({1:'თბილისი',4:'აჭარა'})
municipalities={row['id']:row for row in read('municipality')}
allowedRegions=['თბილისი','აჭარა','გურია','იმერეთი','კახეთი','მცხეთა-მთიანეთი','რაჭა-ლეჩხუმი და ქვემო სვანეთი','სამეგრელო-ზემო სვანეთი','სამცხე-ჯავახეთი','ქვემო ქართლი','შიდა ქართლი']
kinds={1:'ქალაქი',2:'დაბა',3:'სოფელი'}
assert set(areas)=={mid for mid,m in municipalities.items() if regions[m['regionId']] in allowedRegions}
assert len(areas)==len(set(areas.values()))==64
allRows=read('settlements')
assert len(allRows)==len({row['id'] for row in allRows})
rows=[];outOfScope=[];groups=defaultdict(list)
for row in allRows:
    mid=row['municipalityId']; n=row['id']
    if mid not in areas:
        outOfScope.append(row);continue
    assert n>0 and type(n)==int
    region=regions[municipalities[mid]['regionId']]
    kind=kinds[row['type_id']]
    name=row['ge'].strip().removeprefix(kind+' ')
    if kind=='ქალაქი':name=name.removeprefix('ქ. ')
    assert name and region in allowedRegions and areas[mid]
    record=dict(id=f'ge-{n}',sourceId=n,name=name,area=areas[mid],region=region,kind=kind)
    if unit:=row['communityName']: record['unit']=re.sub(r'(\S)\(',r'\1 (',unit.strip())
    rows.append(record);groups[mid,name,kind].append(record)
for entries in groups.values():
    if len(entries)>1 and (len({r.get('unit') for r in entries})<len(entries) or any(not r.get('unit') for r in entries)):
        for r in entries:r['ambiguous']=True
    elif len(entries)==1:
        entries[0].pop('unit',None)
pilot_ids={'abasha': 1847, 'ambrolauri': 1615, 'akhaltsikhe': 551, 'batumi': 5, 'bakhmaro': 1690, 'bolnisi': 3675, 'borjomi': 530, 'gardabani': 3398, 'gori': 3064, 'gudauri': 1774, 'gurjaani': 3200, 'dusheti': 2513, 'zestafoni': 3360, 'zugdidi': 2549, 'tbilisi': 3389, 'telavi': 553, 'terjola': 543, 'kaspi': 3339, 'lagodekhi': 865, 'lanchkhuti': 1839, 'lentekhi': 2063, 'marneuli': 1402, 'martvili': 1614, 'mestia': 2564, 'mtskheta': 2092, 'natakhtari': 1985, 'ozurgeti': 306, 'okami-akhalkalaki': 2571, 'okami-kaspi': 2692, 'oni': 3357, 'rustavi': 734, 'sagarejo': 1162, 'saguramo': 1738, 'samtredia': 1550, 'sachkhere': 3682, 'senaki': 1488, 'sighnaghi': 3672, 'stepantsminda': 2212, 'poti': 1814, 'kareli': 3415, 'keda': 1363, 'kobuleti': 1048, 'kutaisi': 3683, 'kvareli': 3264, 'shuakhevi': 3671, 'chokhatauri': 2617, 'tsageri': 3676, 'tskaltubo': 2393, 'chiatura': 677, 'khashuri': 1946, 'khulo': 3434}
for key,name,area in [["tbilisi", "თბილისი", "თბილისი"],
    ["okami-kaspi", "ოკამი", "კასპი"],
    ["zestafoni", "ზესტაფონი", "ზესტაფონი"],
    ["mtskheta", "მცხეთა", "მცხეთა"],
    ["mestia", "მესტია", "მესტია"],
    ["kutaisi", "ქუთაისი", "ქუთაისი"],
    ["kaspi", "კასპი", "კასპი"],
    ["saguramo", "საგურამო", "მცხეთა"],
    ["natakhtari", "ნატახტარი", "მცხეთა"],
    ["chokhatauri", "ჩოხატაური", "ჩოხატაური"],
    ["bakhmaro", "ბახმარო", "ჩოხატაური"],
    ["ambrolauri", "ამბროლაური", "ამბროლაური"],
    ["oni", "ონი", "ონი"],
    ["tsageri", "ცაგერი", "ცაგერი"],
    ["lentekhi", "ლენტეხი", "ლენტეხი"],
    ["keda", "ქედა", "ქედა"],
    ["shuakhevi", "შუახევი", "შუახევი"],
    ["khulo", "ხულო", "ხულო"],
    ["stepantsminda", "სტეფანწმინდა", "ყაზბეგი"],
    ["batumi", "ბათუმი", "ბათუმი"],
    ["kobuleti", "ქობულეთი", "ქობულეთი"],
    ["ozurgeti", "ოზურგეთი", "ოზურგეთი"],
    ["lanchkhuti", "ლანჩხუთი", "ლანჩხუთი"],
    ["poti", "ფოთი", "ფოთი"],
    ["zugdidi", "ზუგდიდი", "ზუგდიდი"],
    ["senaki", "სენაკი", "სენაკი"],
    ["martvili", "მარტვილი", "მარტვილი"],
    ["abasha", "აბაშა", "აბაშა"],
    ["samtredia", "სამტრედია", "სამტრედია"],
    ["terjola", "თერჯოლა", "თერჯოლა"],
    ["sachkhere", "საჩხერე", "საჩხერე"],
    ["chiatura", "ჭიათურა", "ჭიათურა"],
    ["tskaltubo", "წყალტუბო", "წყალტუბო"],
    ["gori", "გორი", "გორი"],
    ["khashuri", "ხაშური", "ხაშური"],
    ["kareli", "ქარელი", "ქარელი"],
    ["telavi", "თელავი", "თელავი"],
    ["gurjaani", "გურჯაანი", "გურჯაანი"],
    ["sagarejo", "საგარეჯო", "საგარეჯო"],
    ["sighnaghi", "სიღნაღი", "სიღნაღი"],
    ["kvareli", "ყვარელი", "ყვარელი"],
    ["lagodekhi", "ლაგოდეხი", "ლაგოდეხი"],
    ["borjomi", "ბორჯომი", "ბორჯომი"],
    ["akhaltsikhe", "ახალციხე", "ახალციხე"],
    ["rustavi", "რუსთავი", "რუსთავი"],
    ["marneuli", "მარნეული", "მარნეული"],
    ["bolnisi", "ბოლნისი", "ბოლნისი"],
    ["gardabani", "გარდაბანი", "გარდაბანი"],
    ["dusheti", "დუშეთი", "დუშეთი"],
    ["okami-akhalkalaki", "ოკამი", "ახალქალაქი"],
    ["gudauri", "გუდაური", "ყაზბეგი"]]:
    matches=[row for row in rows if row['name']==name and row['area']==area]
    # Existing pilot city routes refer to urban centers, including Keda township, not same-named villages.
    if len(matches)>1: matches=[row for row in matches if row['kind']!='სოფელი']
    assert len(matches)==1 and not matches[0].get('ambiguous'), (key, matches)
    assert matches[0]['sourceId']==pilot_ids[key], ('Review pilot mapping change', key, matches[0])
    matches[0]['id']=key
rows.sort(key=lambda r:(r['name'],r['area'],r['kind'],r.get('unit',''),r['sourceId']))
assert len(rows)==len({r['id'] for r in rows})
assert set(r['region'] for r in rows)==set(allowedRegions)
assert {r['area'] for r in rows}==set(areas.values())
assert all(r['region'] in allowedRegions for r in rows)
assert len({(r['name'],r['area'],r['kind'],r.get('unit')) for r in rows if not r.get('ambiguous')})==len([r for r in rows if not r.get('ambiguous')])

# Group only indistinguishable names. Preserve all source IDs for subsequent diffs.
out={}
for row in rows:
    key=(row['area'],row['name'],row['kind'],row.get('unit',''))
    if key in out:
        assert row.get('ambiguous') and out[key][0].startswith('ge-')
        out[key][0]+='-'+str(row['sourceId'])
    else:
        out[key]=[row['id'],row['name'],row['area'],row['region'],row['kind']]
        if row.get('unit'):out[key].append(row['unit'])
# Compact by municipality. Source data contains no customer addresses.
collection={}
for ident,name,area,region,kind,*unit in out.values():
    group=collection.setdefault(area,dict(region=region,places=[]))
    assert group['region']==region
    group['places'].append([ident,name,kind,*unit])
if len(sys.argv) > 2:
    Path(sys.argv[2]).write_text(json.dumps(rows,ensure_ascii=False),encoding='utf-8')
print(json.dumps(collection,ensure_ascii=False,separators=(',',':')).replace('],[','],\n['))
