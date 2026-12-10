#!/usr/bin/env python3
"""Dibuja los íconos de las apps El Timonel (mismo timón, distinto color y nombre).

Uso:  python3 herramientas/iconos.py <carpeta_salida> <app>
      app = caja | guias | inventario

Crea en la carpeta: icon-only.png, icon-foreground.png, icon-background.png (1024 px; Android usa
fondo + dibujo para el ícono adaptable) y splash.png, splash-dark.png (2732 px).
Después el workflow los convierte con `npx capacitor-assets generate --android`.
"""
import math
import sys

from PIL import Image, ImageDraw, ImageFont

APPS = {
    'caja': {'color': '#4f46e5', 'nombre': 'CAJA'},
    'guias': {'color': '#0f766e', 'nombre': 'GUÍAS'},
    'inventario': {'color': '#c2410c', 'nombre': 'INVENTARIO'},
}
OSCURO = '#0b0d16'
MENTA = '#2dd4bf'
TINTA = '#111827'
FUENTE = '/usr/share/fonts/opentype/inter/Inter-ExtraBold.otf'
X = 4  # se dibuja 4 veces más grande y se achica: bordes suaves


def timon(d, cx, cy, r, color_centro):
    """Timón de barco: aro, 8 rayos que sobresalen con manillas redondas y centro de color con una T."""
    blanco = '#ffffff'
    g = r * 0.13                        # grosor del aro y los rayos
    for k in range(8):
        a = math.pi / 8 * 2 * k
        x2, y2 = cx + math.cos(a) * r * 1.42, cy + math.sin(a) * r * 1.42
        d.line([(cx, cy), (x2, y2)], fill=blanco, width=int(g))
        m = r * 0.14
        d.ellipse([x2 - m, y2 - m, x2 + m, y2 + m], fill=blanco)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=blanco, width=int(g))
    c = r * 0.42
    d.ellipse([cx - c, cy - c, cx + c, cy + c], fill=color_centro)
    f = ImageFont.truetype(FUENTE, int(c * 1.25))
    d.text((cx, cy + c * 0.04), 'T', font=f, fill=TINTA, anchor='mm')


def rotulo(d, cx, y, texto, ancho_max, alto):
    t = int(alto)
    while True:
        f = ImageFont.truetype(FUENTE, t)
        if d.textlength(texto, font=f) + len(texto) * t * 0.06 <= ancho_max or t < 10:
            break
        t -= 2
    # letras un poco separadas
    esp = t * 0.06
    total = sum(d.textlength(ch, font=f) for ch in texto) + esp * (len(texto) - 1)
    x = cx - total / 2
    for ch in texto:
        d.text((x, y), ch, font=f, fill='#ffffff', anchor='lm')
        x += d.textlength(ch, font=f) + esp


def dibujo(lado, app, fondo):
    """Timón con el nombre debajo. Todo cabe en el círculo seguro del ícono adaptable (≈ 60 % del lado)."""
    W = lado * X
    im = Image.new('RGBA', (W, W), APPS[app]['color'] if fondo else (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    cx = W / 2
    r = W * 0.122
    cy = W * 0.425
    timon(d, cx, cy, r, MENTA)
    rotulo(d, cx, W * 0.712, APPS[app]['nombre'], W * 0.40, W * 0.082)
    return im.resize((lado, lado), Image.LANCZOS)


def main():
    salida, app = sys.argv[1], sys.argv[2]
    color = APPS[app]['color']
    dibujo(1024, app, True).convert('RGB').save(f'{salida}/icon-only.png')
    dibujo(1024, app, False).save(f'{salida}/icon-foreground.png')
    Image.new('RGB', (1024, 1024), color).save(f'{salida}/icon-background.png')
    for nombre, fondo in (('splash.png', color), ('splash-dark.png', OSCURO)):
        s = Image.new('RGB', (2732, 2732), fondo)
        t = dibujo(1400, app, False)
        s.paste(t, (666, 666), t)
        s.save(f'{salida}/{nombre}')


if __name__ == '__main__':
    main()
