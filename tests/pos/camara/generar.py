#!/usr/bin/env python3
"""Genera un video .y4m con un código EAN-13 real, para simular la cámara en Chromium.
Uso: python3 generar.py 7802215505263 salida.y4m   (necesita Pillow y ffmpeg)"""
import subprocess, sys, tempfile, os
from PIL import Image, ImageDraw

L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"]
G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"]
R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"]
PARIDAD = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"]

def ean13(c):
    p = PARIDAD[int(c[0])]
    b = "101" + "".join((L if p[i] == "L" else G)[int(d)] for i, d in enumerate(c[1:7])) + "01010"
    return b + "".join(R[int(d)] for d in c[7:]) + "101"

def main(cod, salida):
    bits, m = ean13(cod), 6               # 6 px por barra
    img = Image.new("RGB", (1280, 720), "white")
    d = ImageDraw.Draw(img)
    x0 = (1280 - len(bits) * m) // 2
    for i, b in enumerate(bits):
        if b == "1":
            d.rectangle([x0 + i * m, 230, x0 + (i + 1) * m - 1, 470], fill="black")
    with tempfile.TemporaryDirectory() as t:
        png = os.path.join(t, "c.png"); img.save(png)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-loop", "1", "-i", png, "-t", "3", "-r", "10",
                        "-pix_fmt", "yuv420p", salida], check=True)

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
