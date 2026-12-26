"""Dibuja a Capi, la mascota de El Timonel (personaje original), y guarda todo en marca/capi/.
Uso: python3 herramientas/capi.py
Necesita: playwright (chromium), pillow, numpy, opencv-python-headless y la letra Lilita One (licencia OFL):
  npm i --prefix /tmp/letra @fontsource/lilita-one     (o LETRA=/ruta/al/archivo.woff2)
Pose nueva: agrega una linea en S con (nombre, texto, color, chibi(ojo izq, ojo der, boca, atras, adelante, cejas)).
Ojos: normal, feliz, guino, estrella, cerrado.
SOLO=vivo python3 herramientas/capi.py  = solo el Capi animado (marca/capi/vivo.svg y dentro de las apps de APPS_VIVO). Bocas: grande, sonrisa, o, gato. arm(lado, mano x, mano y, codo x, codo y, mano).
"""
import base64, glob, io, math, os
import numpy as np, cv2
from PIL import Image
from playwright.sync_api import sync_playwright
SALE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'marca', 'capi')
LETRA = os.environ.get('LETRA') or (glob.glob('/tmp/letra/node_modules/@fontsource/lilita-one/files/*latin-400-normal.woff2') or [''])[0]
if not LETRA: raise SystemExit('Falta la letra Lilita One (ver arriba)')
f = base64.b64encode(open(LETRA, 'rb').read()).decode()
D='#1d1950';I='#4f46e5';M='#2dd4bf';C='#ff6b5e'
sy = {
  'timon': '<g stroke="#312a9e" stroke-width="9" stroke-linecap="round"><path d="M60 8V112M8 60H112M23 23L97 97M97 23L23 97"/></g><circle cx="60" cy="60" r="36" fill="none" stroke="#4f46e5" stroke-width="13"/><path d="M27 47A36 36 0 0 1 73 26" fill="none" stroke="#8f89ff" stroke-width="4" stroke-linecap="round"/><circle cx="60" cy="60" r="23" fill="#2dd4bf"/><path d="M48 50H72M60 50V73" stroke="#1d1950" stroke-width="7" stroke-linecap="round"/>',
  'salva': '<circle cx="60" cy="60" r="38" fill="none" stroke="#fffdf5" stroke-width="28"/><circle cx="60" cy="60" r="38" fill="none" stroke="#ff6b5e" stroke-width="28" stroke-dasharray="29.85 29.85" stroke-dashoffset="14.9"/><circle cx="60" cy="60" r="52" fill="none" stroke="#1d1950" stroke-width="4"/><circle cx="60" cy="60" r="24" fill="none" stroke="#1d1950" stroke-width="4"/>',
  'catalejo': '<g transform="rotate(-28 60 60)"><rect x="4" y="50" width="34" height="22" rx="4" fill="#e39b12"/><rect x="34" y="44" width="38" height="34" rx="4" fill="#4f46e5"/><rect x="34" y="64" width="38" height="14" rx="4" fill="#372fb3"/><rect x="68" y="36" width="42" height="50" rx="5" fill="#1d1950"/><rect x="104" y="32" width="13" height="58" rx="5" fill="#ffc933"/><path d="M40 51H64M75 46H98" stroke="#fff" stroke-opacity=".5" stroke-width="5" stroke-linecap="round"/></g>',
  'cofre': '<path d="M12 54V42A26 26 0 0 1 38 16H82A26 26 0 0 1 108 42V54Z" fill="#b8692a"/><rect x="12" y="54" width="96" height="50" rx="5" fill="#f2a944"/><path d="M12 88H108V99A5 5 0 0 1 103 104H17A5 5 0 0 1 12 99Z" fill="#cf7d22"/><path d="M12 54H108M32 17V104M88 17V104" stroke="#1d1950" stroke-width="7"/><circle cx="60" cy="62" r="21" fill="#17a673"/><path d="M50 63L58 71L71 54" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>',
  'cel': '<rect x="28" y="4" width="64" height="112" rx="12" fill="#1d1950"/><rect x="34" y="14" width="52" height="90" rx="5" fill="#b9f5ea"/><path d="M60 34L80 44V68L60 79L40 68V44Z" fill="#f2a944"/><path d="M60 55L80 44V68L60 79Z" fill="#cf7d22"/><path d="M60 34L80 44L60 55L40 44Z" fill="#ffd083"/><path d="M50 39L70 49V57" fill="none" stroke="#fff3d9" stroke-width="4"/><rect x="42" y="87" width="36" height="9" rx="4.5" fill="#4f46e5"/><path d="M53 110H67" stroke="#7d78c9" stroke-width="3" stroke-linecap="round"/>',
}
def _borde(im):
    a=np.array(im); al=a[...,3]
    d=cv2.dilate(al,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(27,27)))
    d=cv2.GaussianBlur(d,(0,0),4).astype(int); d=np.clip((d-128)*4+128,0,255).astype(np.uint8)
    sh=np.roll(cv2.GaussianBlur(d,(0,0),5),8,0)//3
    o=Image.new('RGBA',im.size,(0,0,0,0)); k=Image.new('RGBA',im.size,(10,8,50,255)); k.putalpha(Image.fromarray(sh)); w=Image.new('RGBA',im.size,'white'); w.putalpha(Image.fromarray(d))
    return Image.alpha_composite(Image.alpha_composite(k,w),im)
def svg(b): return f'<style>@font-face{{font-family:L;src:url(data:font/woff2;base64,{f})}}*{{margin:0;font-family:L}}svg{{display:block}}</style><svg width="512" height="512">{b}</svg>'
SK='#ffdcc2';SH='#f5b597';H='#4f46e5';HD='#372fb3';HL='#8f89ff'
ln=f'stroke="{D}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"'
DEF=f'<defs><linearGradient id="ir" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#17145c"/><stop offset=".5" stop-color="#3b35d1"/><stop offset="1" stop-color="{M}"/></linearGradient></defs>'
def star(x,y,r,c,k=.38,n=4,rot=0):
    q=[]
    for i in range(2*n):
        a=math.pi*i/n-math.pi/2+rot; R=r if i%2==0 else r*k; q.append(f'{x+R*math.cos(a):.1f},{y+R*math.sin(a):.1f}')
    return f'<polygon points="{" ".join(q)}" fill="{c}" stroke="{D}" stroke-width="3" stroke-linejoin="round"/>'
def heart(x,y,s,c=C): return f'<path transform="translate({x} {y}) scale({s})" d="M0 24C-34 2-26-24-10-24C-3-24 0-17 0-15C0-17 3-24 10-24C26-24 34 2 0 24Z" fill="{c}" stroke="{D}" stroke-width="{4/s}" stroke-linejoin="round"/>'
def eye(x,k):
    s=-1 if x<256 else 1
    if k=='cerrado': return f'<path d="M{x-21} 186Q{x} 198 {x+21} 186" fill="none" stroke="{D}" stroke-width="8" stroke-linecap="round"/>'
    if k=='feliz': return f'<path d="M{x-21} 190Q{x} 158 {x+21} 190" fill="none" stroke="{D}" stroke-width="8" stroke-linecap="round"/>'
    if k=='guino': return f'<path d="M{x-20} 178Q{x} 196 {x+20} 178M{x+s*20} 178L{x+s*27} 172" fill="none" stroke="{D}" stroke-width="8" stroke-linecap="round"/>'
    e=f'<ellipse cx="{x}" cy="183" rx="21" ry="27" fill="#fff"/><ellipse cx="{x}" cy="184" rx="18" ry="25" fill="url(#ir)"/>'
    if k=='estrella': e+=star(x,184,17,'#ffe066',.45,5).replace('stroke-width="3"','stroke-width="0"')+f'<circle cx="{x-8}" cy="170" r="5" fill="#fff"/>'
    else: e+=f'<ellipse cx="{x}" cy="182" rx="8" ry="12" fill="#0d0b38"/><ellipse cx="{x-6}" cy="172" rx="7" ry="9" fill="#fff"/><circle cx="{x+8}" cy="197" r="4" fill="#fff"/>'
    return e+f'<path d="M{x-s*20} 168Q{x-s*4} 148 {x+s*21} 164L{x+s*28} 160L{x+s*24} 176" fill="none" stroke="{D}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>'
MO={'grande':f'<path d="M234 212Q256 220 278 212Q276 242 256 242T234 212Z" fill="#9c1f34" {ln}/><path d="M243 234Q256 224 269 234Q264 241 256 241T243 234Z" fill="#ff8d8d"/>',
'sonrisa':f'<path d="M241 216Q256 230 271 216" fill="none" {ln}/>',
'o':f'<ellipse cx="256" cy="222" rx="8" ry="10" fill="#9c1f34" {ln}/>',
'gato':f'<path d="M238 214Q247 226 256 215Q265 226 274 214" fill="none" {ln}/>'}
def arm(s,hx,hy,cx,cy,thumb=0):
    x=256+s*62; d=f'M{x} 304Q{cx} {cy} {hx} {hy}'
    t=f'<path d="M{hx} {hy-10}V{hy-34}" stroke="{D}" stroke-width="23" stroke-linecap="round"/><path d="M{hx} {hy-4}V{hy-34}" stroke="{SK}" stroke-width="13" stroke-linecap="round"/>' if thumb==1 else ''
    if thumb==2: t=''.join(f'<path d="M{hx} {hy}L{hx+a} {hy-b}" stroke="{D}" stroke-width="19" stroke-linecap="round"/>' for a,b in F)+''.join(f'<path d="M{hx} {hy}L{hx+a} {hy-b}" stroke="{SK}" stroke-width="10" stroke-linecap="round"/>' for a,b in F)
    L=math.hypot(hx-cx,hy-cy) or 1; ux,uy=(hx-cx)/L,(hy-cy)/L; bx,by=hx-ux*24,hy-uy*24
    base=f'<path d="{d}" fill="none" stroke="{D}" stroke-width="44" stroke-linecap="round"/><path d="{d}" fill="none" stroke="#2b2780" stroke-width="34" stroke-linecap="round"/>'
    cuff=f'<path d="M{bx-uy*17:.0f} {by+ux*17:.0f}L{bx+uy*17:.0f} {by-ux*17:.0f}" stroke="#ffc933" stroke-width="9"/>'
    hand=f'<circle cx="{hx}" cy="{hy}" r="19" fill="{SK}" {ln}/>'
    if thumb==2: return base+cuff+hand+t+f'<circle cx="{hx}" cy="{hy}" r="16" fill="{SK}"/>'
    return base+cuff+t+hand
F=[(-19,24),(-7,33),(7,33),(19,24)]
def prop(i,x,y,s,r=0): return f'<svg x="{x}" y="{y}" width="{s}" height="{s}" viewBox="0 0 120 120" overflow="visible"><g transform="rotate({r} 60 60)">{sy[i]}</g></svg>'
def chibi(eL,eR,mo,back='',front='',brow=0):
    pelo_atras=f'<path d="M164 130C138 180 146 226 132 262L164 250L166 280L194 256H318L346 280L348 250L380 262C366 226 374 180 348 130Z" fill="{HD}" {ln}/>'
    cuerpo=f'<path d="M228 240H284V276H228Z" fill="{SH}"/><path d="M190 300Q194 270 232 264H280Q318 270 322 300L330 400H182Z" fill="#2b2780" {ln}/><path d="M232 264L256 306L280 264Z" fill="#fff" {ln}/><path d="M256 306V400" {ln}/><g fill="#ffc933" stroke="{D}" stroke-width="3"><circle cx="238" cy="330" r="7"/><circle cx="274" cy="330" r="7"/><circle cx="238" cy="356" r="7"/><circle cx="274" cy="356" r="7"/></g><path d="M216 262Q256 292 296 262L302 280Q256 308 210 280Z" fill="{M}" {ln}/><path d="M262 292L292 326L268 334L250 298Z" fill="#1fb3a0" {ln}/>'
    cara=f'<g fill="{SK}" {ln}><circle cx="164" cy="186" r="14"/><circle cx="348" cy="186" r="14"/><path d="M166 140C160 214 210 256 256 256S352 214 346 140C340 92 172 92 166 140Z"/></g><path d="M171 140Q256 176 341 140V152Q256 196 171 152Z" fill="{SH}"/><g fill="#ff8f8f" opacity=".75"><ellipse cx="190" cy="216" rx="15" ry="8"/><ellipse cx="322" cy="216" rx="15" ry="8"/></g>'
    ce=f'<path d="M196 {144+brow}Q212 {136-brow} 230 {142+brow*2}M316 {144+brow}Q300 {136-brow} 282 {142+brow*2}" fill="none" stroke="{HD}" stroke-width="6" stroke-linecap="round"/>'
    fleq=f'<path d="M158 122C150 160 152 190 160 212C168 200 176 180 178 158C184 166 190 168 196 168C204 160 212 148 216 136C222 152 232 160 244 164C250 156 254 146 256 134C264 150 276 160 290 162C294 154 296 146 296 138C304 154 318 164 332 164C336 184 344 200 352 212C360 190 362 160 354 122C330 92 182 92 158 122Z" fill="{H}" {ln}/><path d="M176 128Q214 112 250 116M276 118Q312 118 336 132" fill="none" stroke="{HL}" stroke-width="8" stroke-linecap="round"/>'
    gor=f'<g transform="rotate(-5 256 90)"><path d="M150 72C150 28 208 14 256 14S362 28 362 72C360 96 338 106 338 106H174S152 96 150 72Z" fill="#fff" {ln}/><path d="M174 106C164 100 154 90 151 76C200 98 312 98 361 76C358 90 348 100 338 106Z" fill="#cdd3ee"/><path d="M174 96Q256 112 338 96V120Q256 136 174 120Z" fill="{I}" {ln}/><path d="M178 119Q256 135 334 119" fill="none" stroke="#ffc933" stroke-width="6"/><path d="M182 124Q256 138 330 124Q320 152 256 154T182 124Z" fill="{D}" {ln}/><path d="M206 138Q256 148 300 138" fill="none" stroke="#7d78c9" stroke-width="5" stroke-linecap="round"/>{prop("timon",228,40,56)}</g>'
    return DEF+back+pelo_atras+cuerpo+cara+eye(214,eL)+eye(298,eR)+ce+MO[mo]+fleq+gor+front
SP=star(98,92,24,'#ffe066')+star(420,60,18,M)+star(70,190,13,M)
pan=f'<g transform="rotate(4 390 250)"><rect x="318" y="196" width="150" height="110" rx="12" fill="{D}" stroke="#fff" stroke-width="0"/><rect x="328" y="206" width="130" height="90" rx="5" fill="#e6fffb"/><g fill="{I}"><rect x="342" y="264" width="18" height="24"/><rect x="368" y="250" width="18" height="38"/><rect x="394" y="238" width="18" height="50" fill="{M}"/><rect x="420" y="226" width="18" height="62" fill="{C}"/></g><path d="M340 246L374 228L398 226L436 212" fill="none" stroke="{D}" stroke-width="5" stroke-linecap="round"/></g>'
flecha=f'<path d="M40 330L130 220L190 250L400 60" fill="none" stroke="{D}" stroke-width="38" stroke-linejoin="round"/><path d="M352 34L462 22L440 128Z" fill="#17a673" stroke="{D}" stroke-width="6" stroke-linejoin="round"/><path d="M44 325L130 220L190 250L404 64" fill="none" stroke="#17a673" stroke-width="26" stroke-linejoin="round"/>'
def q(x,y,s,c): return f'<text x="{x}" y="{y}" font-size="{s}" fill="{c}" stroke="{D}" stroke-width="10" paint-order="stroke" stroke-linejoin="round">'
ok=f'<circle cx="96" cy="110" r="38" fill="#17a673" {ln}/><path d="M78 111L91 124L115 96" fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>'
low=arm(-1,190,372,176,340); lowR=arm(1,322,372,336,340)
PREG=''.join(f'<path d="M74 92C74 58 124 58 122 92C120 114 98 112 98 132M98 158V159" fill="none" stroke="{c}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round"/>' for c,w in((D,30),('#ffe066',18)))
S=[('hola-soy-capi','¡Hola, soy Capi!',C,chibi('normal','guino','grande',star(96,96,24,'#ffe066')+heart(74,190,.7,'#ff9db0')+star(440,92,16,M),low+arm(1,424,190,392,300,2))),
('bienvenido','¡Bienvenido a bordo!',I,chibi('normal','normal','grande',SP,low+arm(1,424,190,392,300,2))),
('gracias-capitan','¡Gracias, capitán!',C,chibi('feliz','feliz','grande',heart(92,110,1.1)+heart(428,90,.8,'#ff9db0'),arm(-1,222,336,170,372)+arm(1,290,336,342,372)+heart(256,318,1.5))),
('ayuda','¿Necesita ayuda?','#2b2780',chibi('normal','normal','o',PREG,low+prop('salva',336,208,140)+arm(1,362,268,350,330),-3)),
('revisando','Estoy revisando',I,chibi('guino','normal','gato',''.join(f'<circle cx="{x}" cy="{y}" r="11" fill="{M}" {ln}/>' for x,y in((70,128),(98,116),(126,104))),low+prop('catalejo',296,112,150)+arm(1,374,218,390,310))),
('resuelto','¡Todo en orden!','#0f7f56',chibi('normal','guino','grande',ok,low+arm(1,412,250,376,330,1))),
('respaldo','Datos respaldados','#8a4a10',chibi('feliz','feliz','gato',star(94,110,22,'#ffe066')+star(424,96,18,M),prop('cofre',190,262,132)+arm(-1,196,320,164,356)+arm(1,316,320,348,356))),
('actualizacion','Nueva actualización','#2b2780',chibi('estrella','estrella','grande',SP,low+prop('cel',350,130,130,10)+arm(1,412,250,376,330))),
('demo','¿Vemos una demo?',C,chibi('guino','normal','sonrisa',star(96,110,22,'#ffe066'),low+pan+arm(1,360,310,346,340))),
('ventas','¡Ventas a toda vela!',I,chibi('estrella','estrella','grande',flecha,arm(-1,96,214,128,316)+arm(1,416,214,384,316),4))]
def pag(b,t,c):
    fs=min(56,int(425/(len(t)*(.56 if t[0]=='¿' else .5))))
    return svg(f'{b}<g transform="rotate(-4 256 425)"><path d="M46 384H486L466 476H26Z" fill="{c}" stroke="{D}" stroke-width="6" stroke-linejoin="round"/><path d="M58 393H474" stroke="#fff" stroke-opacity=".45" stroke-width="5" stroke-linecap="round"/><text x="256" y="{432+fs*.35}" font-size="{fs}" fill="#fff" stroke="{D}" stroke-width="7" paint-order="stroke" stroke-linejoin="round" text-anchor="middle">{t}</text></g>')
def cut(im):
    a=np.array(im)[...,3]; k=cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(27,27)); d=(cv2.dilate(a,k)>128).astype(np.uint8)
    n,l,st_,_=cv2.connectedComponentsWithStats(1-d); m=np.zeros_like(a)
    for j in range(1,n):
        if st_[j,4]<2500: m[l==j]=255
    m=cv2.dilate(m,k); w=Image.new('RGBA',im.size,'white'); w.putalpha(Image.fromarray(m))
    return _borde(Image.alpha_composite(w,im))

def suelto(n, a, caja='0 0 512 512'):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{caja}">{a}</svg>'.replace('id="ir"', f'id="ojo-{n}"').replace('url(#ir)', f'url(#ojo-{n})')
AVATAR = f'<defs><clipPath id="cara"><circle cx="256" cy="150" r="142"/></clipPath></defs><circle cx="256" cy="150" r="142" fill="{M}"/><g clip-path="url(#cara)"><g transform="translate(256 158) scale(.98) translate(-256 -150)">{chibi("normal","normal","sonrisa")}</g></g><circle cx="256" cy="150" r="142" fill="none" stroke="{D}" stroke-width="8"/>'
# Capi animado (las apps lo ponen dentro de la página): parpadea solo y, con la clase "hablando" en un padre, mueve la boca.
# Ojos abiertos .cv-oa / cerrados .cv-oc; bocas .cv-bs (sonrisa), .cv-bo (o), .cv-bg (grande). Sin movimiento si el equipo lo pide.
VIVO_CSS = ('.cv-oc,.cv-bo,.cv-bg{opacity:0}'
  '@keyframes cvPa{0%,93%,100%{opacity:1}95%,98%{opacity:0}}@keyframes cvPc{0%,93%,100%{opacity:0}95%,98%{opacity:1}}'
  '.cv-oa{animation:cvPa 4.6s infinite}.cv-oc{animation:cvPc 4.6s infinite}'
  '@keyframes cvBs{0%,100%{opacity:1}25%,75%{opacity:0}}@keyframes cvBo{0%,50%,100%{opacity:0}25%{opacity:1}}@keyframes cvBg{0%,25%,100%{opacity:0}50%,75%{opacity:1}}'
  '.hablando .cv-bs{animation:cvBs .5s steps(1) infinite}.hablando .cv-bo{animation:cvBo .5s steps(1) infinite}.hablando .cv-bg{animation:cvBg .5s steps(1) infinite}'
  '@media (prefers-reduced-motion:reduce){.cv-oa,.cv-oc,.hablando .cv-bs,.hablando .cv-bo,.hablando .cv-bg{animation:none}}')
def vivo():
    a = AVATAR
    ab = eye(214,'normal')+eye(298,'normal'); ce = eye(214,'cerrado')+eye(298,'cerrado')
    if ab not in a or MO['sonrisa'] not in a: raise SystemExit('No se pudo armar el Capi animado')
    a = a.replace(ab, f'<g class="cv-oa">{ab}</g><g class="cv-oc">{ce}</g>', 1)
    a = a.replace(MO['sonrisa'], f'<g class="cv-bs">{MO["sonrisa"]}</g><g class="cv-bo">{MO["o"]}</g><g class="cv-bg" transform="translate(256 214) scale(.8) translate(-256 -214)">{MO["grande"]}</g>', 1)
    return suelto('vivo', f'<style>{VIVO_CSS}</style>' + a, '108 2 296 296').replace('id="cara"', 'id="cara-vivo"').replace('url(#cara)', 'url(#cara-vivo)').replace('<svg ', '<svg class="capi-vivo" ', 1)
# lo guarda en marca/capi/vivo.svg y lo pone dentro de cada app (el Inventario: su repositorio junto a este o INVENTARIO=/ruta) (entre <!--capi-vivo--> y <!--/capi-vivo-->): así funciona sin internet y sin pedir otro archivo
APPS_VIVO = ('pos/index.html', 'guias/index.html', os.environ.get('INVENTARIO', '../inventario') + '/www/index.html')
def poner_vivo():
    v = vivo(); open(f'{SALE}/vivo.svg', 'w').write(v)
    for a in APPS_VIVO:
        r = os.path.join(SALE, '..', '..', a)
        if not os.path.exists(r): print('No está', a, '(el Inventario es otro repositorio: INVENTARIO=/ruta)'); continue
        h = open(r).read(); i, j = h.find('<!--capi-vivo-->'), h.find('<!--/capi-vivo-->')
        if i < 0 or j < i: raise SystemExit('Falta <!--capi-vivo--> en ' + a)
        open(r, 'w').write(h[:i] + '<!--capi-vivo--><template id="capiVivo">' + v + '</template>' + h[j:])
if __name__ == '__main__' and os.environ.get('SOLO') == 'vivo':
    poner_vivo(); raise SystemExit
if __name__ == '__main__':
    for c in ('sin-texto', 'stickers'): os.makedirs(os.path.join(SALE, c), exist_ok=True)
    with sync_playwright() as p:
        g = p.chromium.launch().new_page(viewport={'width': 512, 'height': 512}, device_scale_factor=2)
        def foto(html):
            g.set_content(html); g.evaluate('document.fonts.ready'); g.wait_for_timeout(150)
            return Image.open(io.BytesIO(g.screenshot(omit_background=True))).convert('RGBA')
        hoja = Image.new('RGB', (1500, 640), '#2dd4bf')
        for k, (n, t, c, a) in enumerate(S):
            im = cut(foto(pag(a, t, c))).resize((512, 512), Image.LANCZOS)
            for e in ('png', 'webp'): im.save(f'{SALE}/stickers/{n}.{e}', quality=85)
            open(f'{SALE}/sin-texto/{n}.svg', 'w').write(suelto(n, a))
            im = cut(foto(svg(f'<g transform="translate(0 44)">{a}</g>'))).resize((512, 512), Image.LANCZOS)
            im.save(f'{SALE}/sin-texto/{n}.webp', quality=88)
            r = im.resize((300, 300), Image.LANCZOS); hoja.paste(r, (k % 5 * 300, 10 + k // 5 * 315), r)
        open(f'{SALE}/avatar.svg', 'w').write(suelto('avatar', AVATAR, '108 2 296 296'))
        poner_vivo()
        g.set_viewport_size({'width': 256, 'height': 256})
        foto('<style>*{margin:0}svg{display:block;width:256px;height:256px}</style>' + open(f'{SALE}/avatar.svg').read()).resize((256, 256), Image.LANCZOS).save(f'{SALE}/avatar.webp', quality=90)
        hoja.save(f'{SALE}/vista-previa.png')
