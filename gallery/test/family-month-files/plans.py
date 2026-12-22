# Writes the made-up shift plans beside it, which gallery/test/family-month.test.mjs reads. They are
# kept as files, so this runs only to change them: pip install xlwt==1.3.0 openpyxl==3.1.5, then
# python plans.py . (nobody in them exists).
import datetime as dt
import sys

import openpyxl
import xlwt

out = sys.argv[1]
D = dt.date
WD = ["Mo","Di","Mi","Do","Fr","Sa","So"]
# 31 days of December 2026 for Kim Falk: early, late, night, free
KIM = ["F","F","S","S","","","","N","N","N","","FZA","","S","S","F","F","F","","","U","U","U","U","","","","F","N","N",""]
OTHERS = {"Okafor, Ada": list("FFFFF")+["",""], "Brandt, Jule": list("SSNN")+["","","F"], "Yıldız, Eren": ["","S","S","F","F","N","N"], "Müller, Töns": ["U"]*7}
def others(name, n): return (OTHERS[name]*6)[:n]

# 1. .xls as Excel 97 to 2003: numbered days across, weekdays under them, a title over all, a hidden sheet, a long legend.
wb = xlwt.Workbook()
ws = wb.add_sheet("Plan")
ws.write_merge(0,0,0,33,"Dienstplan Station Süd, Dezember 2026")
ws.write_merge(2,3,0,0,"Nr."); ws.write_merge(2,3,1,1,"Name")
for i in range(31):
    ws.write(2,2+i,i+1); ws.write(3,2+i,WD[D(2026,12,i+1).weekday()])
rows=[("Okafor, Ada",others("Okafor, Ada",31)),("Falk, Kim",KIM),("Brandt, Jule",others("Brandt, Jule",31)),("Yıldız, Eren",others("Yıldız, Eren",31)),("Müller, Töns",others("Müller, Töns",31))]
for r,(n,c) in enumerate(rows):
    ws.write(4+r,0,1001+r); ws.write(4+r,1,n)
    for i,x in enumerate(c):
        if x: ws.write(4+r,2+i,x)
ws.write(10,1,"Stand"); ws.write(10,2,dt.datetime(2026,11,20),xlwt.easyxf(num_format_str="DD.MM.YYYY"))
lg = wb.add_sheet("Legende")
for i in range(260):
    lg.write(i,0,f"Hinweis {i+1}: " + ("Übergabe und Visite am Morgen, bitte pünktlich. " if i%3 else "Teslim saati değişti → bitte lesen. ")*(1+i%4))
hid = wb.add_sheet("Alt"); hid.write(0,0,"alter Plan"); hid.visibility = 1
wb.save(f"{out}/numbered-days.xls")

# 2. .xlsx: real dates across, from the end of one month over the next; two sheets; a name over two merged rows.
wb = openpyxl.Workbook()
info = wb.active; info.title = "Info"; info["A1"] = "Rota of the ward"; info["A2"] = "Questions: ask Ada"
ws = wb.create_sheet("Rota")
ws["A1"] = "Rota"; 
start = D(2026,11,30)
for i in range(35):
    c = ws.cell(2,2+i,start+dt.timedelta(i)); c.number_format = "DD/MM/YYYY"
def put(row,name,codes):
    ws.cell(row,1,name)
    for i,x in enumerate(codes):
        if x: ws.cell(row,2+i,x)
E = {"F":"E","S":"L","N":"N","":"","FZA":"off","U":"AL"}
put(3,"Ada Okafor",others("Okafor, Ada",35))
put(4,"Kim Falk",["E"]+[E[x] for x in KIM]+["","","L"])
put(5,"Jule Brandt",others("Brandt, Jule",35))
wb.save(f"{out}/dates-across.xlsx")

# 3. .xlsx: a day a row, a duty a column, names in the cells.
wb = openpyxl.Workbook(); ws = wb.active; ws.title = "12-2026"
ws.append(["Datum","Tag","Frühdienst","Spätdienst","Nachtdienst","24h-Dienst"])
names = {"F":2,"S":3,"N":4}
for i in range(31):
    d = D(2026,12,i+1); row=[d, WD[d.weekday()],"","","",""]
    for n,c in rows:
        x = c[i]; short = n.split(",")[0]
        if x in names: row[names[x]] = (row[names[x]] + " / " + short).strip(" /")
    if i == 12: row[5] = "Falk"
    ws.append([x if x != "" else None for x in row]); ws.cell(i+2,1).number_format = "DD.MM.YY"
wb.save(f"{out}/names-in-cells.xlsx")

# 4. A page that calls itself .xls, as some programs export.
cells = "".join(f"<td>{WD[D(2026,12,i+1).weekday()]} {i+1}.</td>" for i in range(31))
body = "".join(f"<tr><td>{n}</td>"+"".join(f"<td>{x}</td>" for x in c)+"</tr>\n" for n,c in rows)
open(f"{out}/page.xls","w",encoding="utf-8").write(f"<html><head><meta charset=\"utf-8\"></head><body><table><tr><td colspan=\"32\">Dienste Dezember</td></tr>\n<tr><td>Name</td>{cells}</tr>\n{body}</table></body></html>\n")

# 5. .csv as Excel writes it in German: semicolons, windows-1252; a time range as its entry.
T = {"F":"07:00-15:30","S":"13:00-21:30","N":"21:00-07:30","":"","FZA":"frei","U":"Urlaub"}
lines = ["Dienstplan;"+";"*30, "Name;"+";".join(f"{i+1:02d}.12." for i in range(31)), "\"Müller; Töns\";"+";".join(T[x] for x in others("Müller, Töns",31)), "Kim Falk;"+";".join(T[x] for x in KIM)]
open(f"{out}/german.csv","w",encoding="cp1252",newline="").write("\r\n".join(lines)+"\r\n")
