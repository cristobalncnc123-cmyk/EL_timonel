#!/usr/bin/env python3
"""Lee una planilla .xlsx con openpyxl (como lo haría Excel) y la imprime en JSON. Lo usa pruebaRespaldo."""
import json, sys, zipfile
import openpyxl

ruta = sys.argv[1]
z = zipfile.ZipFile(ruta)
assert z.testzip() is None, 'ZIP dañado'
libro = openpyxl.load_workbook(ruta)
salida = {'hojas': libro.sheetnames, 'datos': {}, 'negrita': {}, 'fijo': {},
          'comprimido': any(i.compress_type == zipfile.ZIP_DEFLATED for i in z.infolist())}
for h in libro.worksheets:
    salida['datos'][h.title] = [[c for c in fila] for fila in h.iter_rows(values_only=True)]
    salida['negrita'][h.title] = bool(h['A1'].font and h['A1'].font.b)
    salida['fijo'][h.title] = h.freeze_panes
print(json.dumps(salida, default=str, ensure_ascii=False))
