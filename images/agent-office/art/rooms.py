# Builds every kind of room, lets Cycles work out the soft light on it, and saves both for the page:
#   look/rooms.json   one record per room: the shape (packed numbers) and where its lamps and screens are
#   look/<room>.webp  how much light falls on each spot; look/<room>-off.webp the same with the lamps off
# The color is not in the light, so the page can paint a wall or a rug in any agent's color.
#
# Run with go.ps1 (see README.md): rooms.py <all | names,with,commas> [samples]
import base64
import json
import math
import os
import random
import sys
import time

import bpy
import numpy as np

here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, here)
import shapes
from shapes import *  # noqa: F403

OUT = os.path.normpath(os.path.join(here, "..", "app", "static", "look"))
os.makedirs(OUT, exist_ok=True)
WANT = ARGS[0] if ARGS else "all"                             # noqa: F821  (go.py sets ARGS)
SAMPLES = int(ARGS[1]) if len(ARGS) > 1 else 64               # noqa: F821
TOP = 6.0                                                     # the brightest light a picture can hold

# ---------- the rooms ----------


def office(kind):
    shell(W, open_front=True)
    rug(1.45, 1.25, 1.3, 0.92)
    put_desk(2.18, 1.3)
    swivel(1.02, 1.32, 44)
    desk_lamp(1.56, 1.6, 0.66)
    mug(1.5, 1.0, 0.66, ["#e2574c", "#3f6f8f", "#d9a13b", "#f3e6cf"][kind])
    if kind == 0:
        window(1.05, 1.1)
        shelf_case(2.62, 1.2, 0.92, 3, 0.38)
        plant(3.2, 2.45)
    if kind == 1:
        box((1.35, D - 0.03, 0.98), (1.7, 0.05, 1.0), mat(HONEY), 0.015)
        box((1.35, D - 0.055, 1.03), (1.6, 0.02, 0.9), mat("#f7f1e4"), 0)
        for x, z, l, c in [(0.95, 1.75, 0.5, "#c9553f"), (1.0, 1.6, 0.62, "#3f6f8f"), (0.9, 1.45, 0.42, "#3f6f8f"), (0.97, 1.3, 0.56, "#4f7f55")]:
            box((x, D - 0.07, z), (l, 0.01, 0.03), mat(c), 0)
        for x, z, c in [(1.6, 1.6, "#e0a458"), (1.88, 1.62, "#c9a0c9"), (1.72, 1.28, "#8fb8c0"), (1.98, 1.3, "#e0a458")]:
            box((x, D - 0.07, z), (0.19, 0.01, 0.17), mat(c), 0)
        shelf_case(2.95, 0.8, 0, 5, 0.4)
        plant(0.42, 2.5, 0.95, "#d9a13b")
    if kind == 2:
        shelf_case(0.85, 1.25, 0, 5, 0.4)
        window(2.45, 1.05, drapes="#c98a3c")
        floor_lamp(3.15, 2.35, 16)
        small_plant(2.9, 1.5, 0.66)
    if kind == 3:
        picture(0.75, 1.2, 0.6, 0.75)
        picture(1.45, 1.45, 0.42, 0.42, ["#8fb8c0", "#f1e2c4", "#c9855a", "#fff2cf"], DARK)
        picture(1.45, 0.98, 0.42, 0.3, ["#c9855a"], WOOD)
        for z in (1.5, 1.08):
            box((2.65, D - 0.12, z), (1.3, 0.22, 0.04), mat(WOOD), 0.01)
        books(2.1, 2.6, D - 0.11, 1.54, 0.26)
        small_plant(2.85, D - 0.12, 1.54)
        small_plant(3.1, D - 0.12, 1.54, "#b5563f")
        ball((2.2, D - 0.12, 1.2), 0.085, mat("#6f9aa8"))
        books(2.45, 3.2, D - 0.11, 1.12, 0.26)
        plant(3.2, 2.4, 1.05, "#6f9aa8")
        floor_lamp(0.38, 2.5, 18)


def files():
    shell(W)
    for x in (0.62, 1.78):
        shelf_case(x, 1.12, 0, 5, 0.43)
    for s in (-1, 1):                                         # a ladder
        tube((1.2 + s * 0.16, 2.35, 0), (1.2 + s * 0.16, 2.66, 2.1), 0.02, mat(HONEY), n=8)
    for k in range(6):
        tube((1.04, 2.4 + k * 0.045, 0.3 + k * 0.3), (1.36, 2.4 + k * 0.045, 0.3 + k * 0.3), 0.014, mat(HONEY), n=6)
    rug(2.85, 1.25, 0.72, 0.72, color="#8a3f34", code=PLAIN)
    armchair(2.9, 1.45, -28, "#4f7f6a")
    floor_lamp(3.28, 2.2, 24)
    picture(2.95, 1.35, 0.6, 0.5)
    side_table(2.3, 0.95, 0.2)
    box((2.3, 0.95, 0.43), (0.2, 0.15, 0.04), mat("#b5483a"), 0.006, (0, 0, 0.4))
    mug(2.2, 0.86, 0.43, "#f3e6cf")


def meeting(w):
    shell(w)
    bw, f = (2.9 if w > 5 else 2.6), D - 0.07
    box((0.28 + bw / 2, D - 0.03, 0.88), (bw, 0.05, 1.15), mat(HONEY), 0.015)
    box((0.28 + bw / 2, D - 0.055, 0.93), (bw - 0.1, 0.02, 1.05), mat("#f7f1e4"), 0)
    for x, z, sx, sz, c in [
            (0.75, 1.62, 0.42, 0.2, "#9fc4cf"), (1.4, 1.62, 0.42, 0.2, "#f0c48a"), (2.05, 1.62, 0.42, 0.2, "#b4d0a8"),
            (1.07, 1.71, 0.2, 0.02, "#5b4a3e"), (1.72, 1.71, 0.2, 0.02, "#5b4a3e"),
            (0.95, 1.38, 0.9, 0.03, "#c9553f"), (0.85, 1.26, 0.7, 0.03, "#3f6f8f"), (0.9, 1.14, 0.8, 0.03, "#4f7f55"),
            (2.1, 1.15, 0.2, 0.19, "#e0a458"), (2.36, 1.17, 0.2, 0.19, "#c9a0c9")]:
        box((x, f, z), (sx, 0.01, sz), mat(c), 0)
    if w > 5:
        rug(5.3, 1.35, 1.45, 0.95, color="#7f4a4a", code=PLAIN)
        tube((5.3, 1.35, 0.64), (5.3, 1.35, 0.7), 1, mat(HONEY), n=36).scale = (1.1, 0.6, 1)
        lathe((5.3, 1.35, 0), [(0.34, 0.0), (0.3, 0.05), (0.08, 0.12), (0.08, 0.64)], mat(DARK), 20)
        for x, y, h in [(4.35, 2.0, 25), (5.3, 2.2, 0), (6.25, 2.0, -25), (4.2, 0.85, 120), (6.4, 0.85, -120)]:
            swivel(x, y, h, "#8f6a3c")
        for x, y, r in [(4.9, 1.5, 0.2), (5.6, 1.2, -0.3)]:
            box((x, y, 0.7), (0.24, 0.32, 0.008), mat("#f7f1e4"), 0, (0, 0, r))
        mug(5.25, 1.6, 0.7)
        mug(5.95, 1.4, 0.7, "#3f6f8f")
        small_plant(5.3, 1.3, 0.7)
        window(4.7, 1.0)
        window(6.2, 1.0)
        plant(3.55, 2.45)
        plant(6.95, 0.5, 0.9, "#d9a13b")
        hanging_lamp(5.3, 1.35, 1.6, 0.27, 30, 1.0)
    else:
        plant(3.2, 2.45)
        for x, c in ((1.0, "#b5563f"), (2.3, "#d9a13b")):
            ball((x, 0.6, 0.17), (0.3, 0.3, 0.2), mat(c))
        floor_lamp(3.25, 1.7, 20)


def coffee():
    shell(W, floor=("#9b6b48", "#a8774f", "#916341"))
    rug(1.6, 1.15, 1.5, 0.85, color="#9a4a38", code=PLAIN)
    stone = ["#b8a894", "#a89783", "#c4b5a0"]                 # the fireplace
    for s in (-1, 1):
        for k in range(6):
            box((1.15 + s * 0.48, D - 0.16, k * 0.15), (0.24, 0.32, 0.145), mat(stone[(k + s) % 3]), 0.02)
    box((1.15, D - 0.16, 0.8), (1.2, 0.32, 0.22), mat(stone[0]), 0.02)
    box((1.15, D - 0.2, 1.02), (1.36, 0.42, 0.07), mat(DARK), 0.015)
    box((1.15, D - 0.03, 0), (0.75, 0.03, 0.8), mat("#2a1a14"), 0)
    box((1.15, D - 0.28, 0), (1.3, 0.5, 0.05), mat(stone[1]), 0.015)
    for x, y, r in [(1.02, D - 0.2, 0.3), (1.25, D - 0.2, -0.25), (1.14, D - 0.16, 0.05)]:
        tube((x - 0.18, y + r * 0.1, 0.1), (x + 0.18, y - r * 0.1, 0.12), 0.045, mat(DARK), n=8)
    info["flames"] = [[1.15, D - 0.2, 0.1]]
    lamp((1.15, D - 0.36, 0.32), 22, FIRE, 0.12, halo=1.3)
    picture(1.15, 1.25, 0.72, 0.5, ["#8fb8c0", "#7f9a78", "#51745c", "#fff2cf"])
    small_plant(0.65, D - 0.2, 1.09)
    mug(1.68, D - 0.2, 1.09, "#e0a458")
    box((2.85, D - 0.3, 0), (1.25, 0.56, 0.86), mat("#6f8a6a"), 0.015)          # the coffee bar
    for k in range(2):
        box((2.55 + k * 0.6, D - 0.585, 0.1), (0.52, 0.02, 0.68), mat("#80997a"), 0.01)
        ball((2.75 + k * 0.2, D - 0.61, 0.62), 0.02, mat(BRASS))
    box((2.85, D - 0.3, 0.86), (1.32, 0.62, 0.05), mat(HONEY), 0.012)
    box((2.55, D - 0.28, 0.91), (0.36, 0.32, 0.4), mat("#b5483a"), 0.03)
    box((2.55, D - 0.45, 0.94), (0.24, 0.06, 0.2), mat("#2b2320"), 0.01)
    for k, c in enumerate(["#f3e6cf", "#e0a458", "#6f9aa8"]):
        mug(2.9 + k * 0.14, D - 0.4, 0.91, c)
    lathe((3.25, D - 0.2, 0.91), [(0.0, 0), (0.07, 0), (0.07, 0.2), (0.0, 0.22)], mat("#d8c7a6"))
    box((2.95, D - 0.12, 1.55), (1.0, 0.2, 0.035), mat(WOOD), 0.01)
    for k, c in enumerate(["#e2574c", "#f3e6cf", "#6f9aa8", "#e0a458", "#f3e6cf"]):
        mug(2.58 + k * 0.17, D - 0.12, 1.585, c)
    for x, h, c in [(0.65, 14, "#a6523c"), (1.64, 0, "#c98a3c"), (2.62, -14, "#a6523c")]:
        armchair(x, 1.28, h, c)
    side_table(2.13, 0.95)
    mug(2.1, 0.93, 0.43, "#f3e6cf")
    hanging_lamp(2.9, 2.2, 1.85, 0.17, 14, 0.8)


def you():
    shell(W)
    rug(1.7, 1.3, 1.5, 1.05, round_=False, color="#8a3f34", code=PLAIN)
    box((1.05, 1.5, 0.0), (1.6, 0.75, 0.6), mat(DARK), 0.02)
    box((1.05, 1.5, 0.6), (1.76, 0.88, 0.06), mat(WOOD), 0.02)
    for k in range(3):
        box((0.55 + k * 0.5, 1.12, 0.08), (0.42, 0.02, 0.44), mat(WOOD), 0.01)
    armchair(0.95, 2.25, 0, "#7a3f30")
    box((1.1, 1.45, 0.66), (0.5, 0.34, 0.02), mat("#3a3330"), 0.008)
    box((1.1, 1.28, 0.67), (0.5, 0.02, 0.32), mat("#3a3330"), 0.008, (math.radians(16), 0, 0))
    desk_lamp(0.4, 1.6, 0.66, "#9fd6a0", 9)
    mug(1.6, 1.35, 0.66, "#e0a458")
    box((1.65, 1.65, 0.66), (0.24, 0.3, 0.06), mat("#b5483a"), 0.008)
    small_plant(0.35, 1.3, 0.66)
    window(1.0, 1.25, drapes="#4f7f6a")
    shelf_case(2.75, 1.2, 0, 5, 0.4)
    floor_lamp(2.0, 2.6, 18)


def servers(w):
    shell(w, floor=("#8a6b52", "#937259", "#82644c"))
    for k in range(min(5, int((w / W * 66 - 8) // 20))):
        x = (5 + k * 20 + 8.5) * W / 66
        box((x, 2.5, 0), (0.94, 0.8, 1.86), mat(DARK), 0.03)
        box((x, 2.095, 0.06), (0.82, 0.02, 1.74), mat("#1d1a1c"), 0.01)
        for r in range(7):
            box((x, 2.08, 0.12 + r * 0.235), (0.76, 0.02, 0.2), mat("#332d30"), 0.008)
            box((x - 0.2, 2.068, 0.2 + r * 0.235), (0.26, 0.008, 0.03), mat("#5a5052"), 0)
            for q in range(5):
                ball((x + 0.12 + q * 0.055, 2.066, 0.22 + r * 0.235), (0.014, 0.008, 0.014), mat(["#7dffa8", "#ffc16b", "#7dffa8", "#8fd0ff"][(k + r * 2 + q) % 4], BLINK))
        panel((x, 1.95, 1.0), (0.7, 1.5), 1.2, (0.6, 1.0, 0.75), (math.radians(90), 0, 0))
    if w > 5:
        rug(6.2, 1.1, 0.9, 0.8, color="#4f7f6a", code=PLAIN)
        armchair(6.2, 1.4, -14, "#c98a3c")
        floor_lamp(6.95, 2.2, 26)
        picture(6.4, 1.2, 0.72, 0.6)
        plant(5.75, 2.6)
    else:
        floor_lamp(3.15, 2.3, 24)
        plant(3.1, 1.1, 0.9)


def vacant():
    shell(W, strings=False)
    for x, y, s, r in [(0.6, 2.4, 0.62, 0.15), (1.25, 2.55, 0.48, -0.2), (3.1, 2.45, 0.55, 0.3)]:
        box((x, y, 0), (s, s * 0.8, s * 0.75), mat("#c79a62"), 0.01, (0, 0, r))
        box((x, y, s * 0.75), (s * 0.18, s * 0.8, 0.006), mat("#e6cf9f"), 0, (0, 0, r))
    box((0.62, 2.42, 0.47), (0.42, 0.34, 0.3), mat("#d3a870"), 0.01, (0, 0, -0.25))
    lathe((2.4, 2.5, 0), [(0.0, 0), (0.13, 0), (0.15, 0.24), (0.13, 0.24), (0.12, 0.2), (0.0, 0.2)], mat("#6f9aa8"))
    tube((2.35, 2.45, 0.2), (2.58, 2.6, 0.5), 0.015, mat(HONEY), n=6)
    plus = mat("#ffe2a8", ALWAYS)
    box((1.8, 1.2, 0.012), (1.0, 0.3, 0.05), plus, 0.02)
    box((1.8, 1.2, 0.012), (0.3, 1.0, 0.05), plus, 0.02)
    tube((1.8, 1.9, 1.9), (1.8, 1.9, 2.6), 0.008, mat(DARK), n=5)
    ball((1.8, 1.9, 1.84), 0.06, mat("#ffd58a", GLOW))
    lamp((1.8, 1.9, 1.76), 18, halo=0.8)


def lounge(kind):
    shell(W)
    if kind == 0:
        rug(1.78, 1.2, 1.4, 0.85, color="#4f7f6a", code=PLAIN)
        sofa(1.78, 1.9, 2.3, "#b5663f")
        cat(1.78, 1.8, 0.39)
        box((1.78, 0.85, 0.28), (0.7, 0.42, 0.05), mat(HONEY), 0.02)
        for sx in (-0.28, 0.28):
            for sy in (-0.17, 0.17):
                tube((1.78 + sx, 0.85 + sy, 0), (1.78 + sx, 0.85 + sy, 0.28), 0.02, mat(DARK), n=8)
        box((1.64, 0.85, 0.33), (0.2, 0.26, 0.03), mat("#3f6f8f"), 0.006, (0, 0, 0.3))
        mug(1.95, 0.9, 0.33, "#f3e6cf")
        window(1.78, 1.5)
        floor_lamp(3.25, 2.4, 26)
        plant(0.35, 2.45, 1.1)
        plant(3.3, 0.5, 0.7, "#d9a13b")
    if kind == 1:                                             # only in December: a tree with presents
        rug(1.75, 1.35, 1.2, 1.0, color="#8a3f34", code=PLAIN)
        tube((1.75, 1.75, 0), (1.75, 1.75, 0.3), 0.07, mat(DARK), n=10)
        for k in range(4):
            lathe((1.75, 1.75, 0.22 + k * 0.4), [(0.72 - k * 0.16, 0.0), (0.4 - k * 0.1, 0.36), (0.12 - k * 0.03, 0.56)], mat(LEAVES[k % 2]), 22)
        for k in range(36):
            z, a = 0.3 + 1.5 * k / 36, k * 2.4
            r = 0.74 - 0.4 * z + 0.05
            spot = (1.75 + math.cos(a) * r, 1.75 + math.sin(a) * r, z)
            if k % 3:
                ball(spot, 0.028, mat("#ffd58a", GLOW))
            else:
                ball(spot, 0.05, mat(["#b5483a", "#d9a13b", "#f3e6cf"][k // 3 % 3]))
        ball((1.75, 1.75, 2.06), 0.075, mat("#ffe08a", GLOW))
        lamp((1.75, 0.95, 1.0), 12, halo=1.2)
        lamp((1.75, 1.75, 2.2), 5, halo=0.5)
        for x, y, s, c, r in [(1.15, 1.2, 0.3, "#b5483a", 0.2), (2.3, 1.15, 0.36, "#4f7f55", -0.3), (1.6, 0.95, 0.24, "#e0a458", 0.1), (2.6, 1.6, 0.26, "#6f9aa8", 0.4)]:
            box((x, y, 0.02), (s, s * 0.9, s * 0.7), mat(c), 0.012, (0, 0, r))
            box((x, y, 0.02), (s * 0.18, s * 0.92, s * 0.71), mat(CREAM), 0, (0, 0, r))
            box((x, y, 0.02), (s * 1.01, s * 0.16, s * 0.71), mat(CREAM), 0, (0, 0, r))
        window(0.75, 0.9)
        armchair(3.0, 1.75, -35, "#4f7f6a")
        floor_lamp(3.25, 2.5, 18)
    if kind == 2:
        rug(1.8, 1.2, 1.4, 0.85, color="#7f4a4a", code=PLAIN)
        shelf_case(0.85, 1.3, 0, 2, 0.4)
        small_plant(0.45, D - 0.15, 0.86)
        mug(1.0, D - 0.15, 0.86)
        for x, c in ((1.2, "#d9a13b"), (2.35, "#6f9aa8")):
            ball((x, 1.3, 0.2), (0.4, 0.38, 0.24), mat(c))
            ball((x, 1.45, 0.4), (0.32, 0.2, 0.2), mat(c))
        picture(0.85, 1.25, 0.8, 0.6)
        window(2.5, 1.1, drapes="#c98a3c")
        floor_lamp(1.75, 2.5, 22)
        plant(3.2, 2.3, 1.15)


def corridor_floor(w):
    box((w / 2, -HALL_D / 2, -0.14), (w, HALL_D, 0.12), mat("#8d5f3d"), 0)
    for k in range(6):
        box((w / 2, -(k + 0.5) * HALL_D / 6, -0.021), (w, HALL_D / 6 - 0.012, 0.022), mat(["#96663f", "#8d5f3a", "#9d6d46"][k % 3]), 0.003)
    box((w / 2, -1.22, 0.0), (w, 1.12, 0.014), mat("#93402f"), 0)
    for dy in (-0.5, 0.5):
        box((w / 2, -1.22 + dy, 0.0), (w, 0.04, 0.017), mat("#e8c98f"), 0)
    for k in range(round(w / 0.6)):                           # the pattern of the runner
        x = (k + 0.5) * w / round(w / 0.6)
        box((x, -1.22, 0.0), (0.3, 0.3, 0.0165), mat("#b9694a"), 0, (0, 0, math.radians(45)))
        box((x, -1.22, 0.0), (0.17, 0.17, 0.018), mat("#e8c98f"), 0, (0, 0, math.radians(45)))
        box((x, -1.22, 0.0), (0.09, 0.09, 0.0195), mat("#3f6f6a"), 0, (0, 0, math.radians(45)))
    box((w / 2, -HALL_D + 0.06, -0.14), (w, 0.14, 0.2), mat(WOOD), 0)          # the edge
    for dx in (-W, 0, W):                                     # the same light to the left and right, so that the pieces match
        panel((W / 2 + dx, -1.0, 2.9), (3.4, 1.6), 40, SOFT)
        lamp((W / 2 + dx, -0.9, 2.0), 12, WARM, 0.2, seen=False)


def corridor():
    corridor_floor(W)
    n = 12                                                    # fairy lights along the edge
    for k in range(n):
        def z(q):
            return -0.16 - 0.07 * math.sin(math.pi * ((q / n * 3) % 1))
        tube((k * W / n, -2.03, z(k)), ((k + 1) * W / n, -2.03, z(k + 1)), 0.006, mat("#4a3a2c"), n=4, caps=False)
        ball(((k + 0.5) * W / n, -2.035, z(k + 0.5) - 0.03), (0.024, 0.024, 0.032), mat("#ffd58a", GLOW))


def hall(kind):
    w = LIFT_W
    corridor_floor(w)
    panel((w / 2, 1.2, 3.6), (1.1, 2.4), 24, SOFT)
    if kind == "lift":
        for k in range(8):
            box((w / 2, (k + 0.5) * D / 8, -0.1), (w, D / 8 * 0.985, 0.1), mat(["#a8744a", "#b07c50", "#9f6c44"][k % 3]), 0.004)
        box((w / 2, D + 0.03, -0.1), (w, 0.06, H + 0.1), mat("#7a4a38"), 0)
        box((w / 2, D - 0.02, 0), (1.0, 0.05, 1.86), mat(BRASS), 0.015)
        box((w / 2, D - 0.035, 0), (0.84, 0.05, 1.76), mat("#3a2a22"), 0)
        info["lift"] = [w / 2, D - 0.075, 0.0, 0.84, 1.74]
        lathe((w / 2, D - 0.07, 1.98), [(0.1, 0.0), (0.05, 0.1), (0.0, 0.1)], mat("#ffcf8a", GLOW))
        lamp((w / 2, D - 0.3, 1.94), 12, halo=0.7)
        box((w / 2, 1.5, 0), (0.8, 2.2, 0.014), mat("#93402f"), 0.004)
        box((w / 2, D + 0.02, H - 0.02), (w, 0.1, 0.05), mat(WOOD), 0.01)
        plant(0.98, 0.35, 0.75, "#d9a13b")
        slab(SIDE, 0.025, 0.05, mat("#cbb79c", WALL))
        slab(SIDE_TOP, 0.025, 0.07, mat(WOOD))
        return
    steps = 12                                                # stairs, down from the corridor of the row above
    for k in range(steps):
        z, y = 2.4 * (1 - (k + 1) / steps), D - (k + 0.5) * D / steps
        if z < 0.01:
            box((w / 2, y, -0.1), (w, D / steps, 0.1), mat("#a8744a"), 0.004)
            continue
        box((w / 2, y, 0), (w, D / steps, z), mat(["#a8744a", "#b07c50"][k % 2]), 0.01)
        box((w / 2, y - 0.004, 0), (0.7, D / steps + 0.01, z + 0.012), mat("#93402f"), 0.008)
    for k in range(5):
        y = D - 0.1 - k * 0.7
        tube((0.06, y, max(0, 2.4 * y / D - 0.2)), (0.06, y, 2.4 * y / D + 0.8), 0.018, mat(BRASS), n=8)
    tube((0.06, D - 0.05, 3.18), (0.06, 0.15, 0.92), 0.028, mat(DARK), n=8)


ROOMS = {
    "office0": lambda: office(0), "office1": lambda: office(1), "office2": lambda: office(2), "office3": lambda: office(3),
    "files": files, "meeting1": lambda: meeting(W), "meeting2": lambda: meeting(2 * W), "coffee": coffee, "you": you,
    "servers1": lambda: servers(W), "servers2": lambda: servers(2 * W), "vacant": vacant,
    "lounge0": lambda: lounge(0), "lounge1": lambda: lounge(1), "lounge2": lambda: lounge(2),
    "corridor": corridor, "lift": lambda: hall("lift"), "stairs": lambda: hall("stairs"),
}
WIDE, NARROW = {"meeting2", "servers2"}, {"lift", "stairs"}

# ---------- light and saving ----------


def setup():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    made.clear()
    mats.clear()
    info.clear()
    scene = bpy.context.scene
    scene.world = bpy.data.worlds.new("world")
    scene.world.use_nodes = True
    sky = next(n for n in scene.world.node_tree.nodes if n.type == "BACKGROUND").inputs
    sky[0].default_value, sky[1].default_value = linear("#8f86a8"), 0.30
    scene.render.engine = "CYCLES"
    c = scene.cycles
    c.samples, c.use_adaptive_sampling, c.max_bounces, c.diffuse_bounces, c.sample_clamp_indirect = SAMPLES, False, 6, 4, 4
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "HIP"
    prefs.get_devices()
    for d in prefs.devices:
        d.use = d.type == "HIP" and "9060" in d.name
    c.device = "GPU" if any(d.use for d in prefs.devices) else "CPU"
    return sky


def join():
    for o in bpy.context.scene.objects:
        o.select_set(False)
    for o in made:
        o.select_set(True)
    bpy.context.view_layer.objects.active = made[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.join()
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.quads_convert_to_tris()
    bpy.ops.object.mode_set(mode="OBJECT")
    return bpy.context.view_layer.objects.active


def column(things, name, width, kind=float):
    values = np.empty(len(things) * width, kind)
    things.foreach_get(name, values)
    return values.reshape(-1, width) if width > 1 else values


def unwrap(o, width):
    """Only what can be seen gets a place in the picture: never the back or the underside."""
    me = o.data
    n, c = column(me.polygons, "normal", 3), column(me.polygons, "center", 3)
    hidden = (n[:, 1] > 0.8) | (n[:, 2] < -0.6) | ((n[:, 0] < -0.9) & (c[:, 0] < 0.01)) | ((n[:, 0] > 0.9) & (c[:, 0] > width - 0.01)) | (c[:, 2] < -0.35)
    me.uv_layers.new(name="light")
    bpy.context.tool_settings.mesh_select_mode = (False, False, True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="DESELECT")
    bpy.ops.object.mode_set(mode="OBJECT")
    me.polygons.foreach_set("select", ~hidden)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(58), island_margin=0.0022)
    bpy.ops.object.mode_set(mode="OBJECT")
    uv, start = column(me.uv_layers["light"].data, "uv", 2), column(me.polygons, "loop_start", 1, int)
    for k in range(3):
        uv[start[hidden] + k] = (-2 - 0.1 * (k == 1), -2 - 0.1 * (k == 2))
    me.uv_layers["light"].data.foreach_set("uv", uv.ravel())
    return ~hidden


def bake(o, size, path):
    image = bpy.data.images.new("light", size, size, float_buffer=True, alpha=False)
    image.colorspace_settings.name = "Non-Color"
    for m in o.data.materials:
        nodes = m.node_tree.nodes
        node = nodes.get("target") or nodes.new("ShaderNodeTexImage")
        node.name, node.image = "target", image
        nodes.active = node
    b = bpy.context.scene.render.bake
    b.use_pass_direct, b.use_pass_indirect, b.use_pass_color, b.margin = True, True, False, 8
    bpy.ops.object.bake(type="DIFFUSE")
    px = np.empty(size * size * 4, np.float32)
    image.pixels.foreach_get(px)
    px = px.reshape(-1, 4)
    bright = float(np.percentile(px[:, :3], 99))
    px[:, :3] = np.clip(px[:, :3] / TOP, 0, 1) ** (1 / 2.4)
    px[:, 3] = 1
    out = bpy.data.images.new("out", size, size, alpha=False)
    out.colorspace_settings.name = "Non-Color"
    out.pixels.foreach_set(px.ravel())
    out.filepath_raw, out.file_format = path, "WEBP"
    out.save(filepath=path, quality=86)
    return bright


def pack(o, seen):
    """Every corner once: place in millimetres, spot in the light picture, color and code."""
    me = o.data
    verts, loops = column(me.vertices, "co", 3), column(me.loops, "vertex_index", 1, int)
    uv, which, start = column(me.uv_layers["light"].data, "uv", 2), column(me.polygons, "material_index", 1, int), column(me.polygons, "loop_start", 1, int)
    colors = []
    for m in me.materials:
        color, code = m.name.split(".")[0].split(" ")
        colors.append([int(color[k:k + 2], 16) for k in (1, 3, 5)] + [int(code)])
    faces = np.nonzero(seen)[0]
    corner = (start[faces][:, None] + np.arange(3)).ravel()
    row = np.zeros(len(corner), dtype=[("p", "<i2", 3), ("pad", "<i2"), ("uv", "<u2", 2), ("c", "u1", 4)])
    row["p"] = np.round(verts[loops[corner]] * 1000)
    row["uv"] = np.round(np.clip(uv[corner], 0, 1) * 65535)
    row["c"] = np.array(colors, np.uint8)[np.repeat(which[faces], 3)]
    unique, index = np.unique(row, return_inverse=True)
    index = index.ravel().astype("<u2" if len(unique) < 65536 else "<u4")
    return unique.tobytes(), index.tobytes(), len(unique), len(index) // 3, index.itemsize


def rounded(v):
    return [rounded(q) for q in v] if isinstance(v, (list, tuple)) else round(v, 3)


path, rows = os.path.join(OUT, "rooms.json"), {}
if os.path.exists(path):
    with open(path, encoding="utf-8") as f:
        rows = {r["name"]: r for r in json.load(f)}
for name in (ROOMS if WANT == "all" else WANT.split(",")):
    began = time.time()
    sky = setup()
    random.seed(sum(map(ord, name)))
    ROOMS[name]()
    width = LIFT_W if name in NARROW else 2 * W if name in WIDE else W
    o = join()
    seen = unwrap(o, width)
    size = 1024 if name in WIDE or name.startswith(("office", "coffee")) else 512 if name in NARROW else 768
    bright = bake(o, size, os.path.join(OUT, name + ".webp"))
    if name.startswith("office"):
        for light in bpy.context.scene.objects:
            if light.type == "LIGHT" and light.get("on") == 1:
                light.hide_render = True
        sky[0].default_value, sky[1].default_value = linear("#7f8fc4"), 0.34
        bake(o, 256, os.path.join(OUT, name + "-off.webp"))
    data, index, corners, tris, wide = pack(o, seen)
    rows[name] = {"name": name, "width": width, **{k: rounded(v) for k, v in info.items()},
                  "index": wide, "corners": base64.b64encode(data).decode(), "faces": base64.b64encode(index).decode()}
    print(f"{name}: {corners} corners, {tris} triangles, {len(data) + len(index)} bytes, light {bright:.2f}, {time.time() - began:.0f} s", flush=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in rows.values()) + "\n]\n")
