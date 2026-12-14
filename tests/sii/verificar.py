# Revisión independiente (lxml + openssl) de los XML del SII que arma supabase/functions/_shared/sii.
# Uso: python3 verificar.py c14n <archivo> <ID>        → imprime el canónico (lxml) del elemento con ese ID
#      python3 verificar.py ted <archivo> <pub.pem>   → verifica cada timbre (DD firmado con la clave del CAF)
import sys, subprocess, tempfile, base64, os
from lxml import etree

def cargar(p):
    return etree.parse(p, etree.XMLParser(remove_blank_text=False))

def sin_ns(el):
    el = etree.fromstring(etree.tostring(el))
    for x in el.iter():
        if isinstance(x.tag, str) and '}' in x.tag:
            x.tag = x.tag.split('}', 1)[1]
    etree.cleanup_namespaces(el)
    return el

modo, archivo = sys.argv[1], sys.argv[2]
doc = cargar(archivo)
if modo == 'c14n':
    el = doc.xpath('//*[@ID=$i]', i=sys.argv[3])[0]
    sys.stdout.buffer.write(etree.tostring(el, method='c14n'))
elif modo == 'ted':
    pub = sys.argv[3]
    malos = 0
    teds = doc.xpath('//*[local-name()="TED"]')
    for ted in teds:
        dd = sin_ns(ted.xpath('*[local-name()="DD"]')[0])
        for x in dd.iter():
            if len(x):
                x.text = None
            x.tail = None
        datos = etree.tostring(dd, encoding='ISO-8859-1', xml_declaration=False)
        firma = base64.b64decode(ted.xpath('*[local-name()="FRMT"]')[0].text)
        with tempfile.TemporaryDirectory() as d:
            open(os.path.join(d, 'd'), 'wb').write(datos)
            open(os.path.join(d, 's'), 'wb').write(firma)
            r = subprocess.run(['openssl', 'dgst', '-sha1', '-verify', pub, '-signature', os.path.join(d, 's'), os.path.join(d, 'd')], capture_output=True)
            if r.returncode != 0:
                malos += 1
    print(f'{len(teds)} {malos}')
