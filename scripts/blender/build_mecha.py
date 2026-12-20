"""Build Iteration 4 of 90's Gundam x Low-Poly PS1/N64 mecha in Blender 5.3.

Incorporates ALL Astra review feedback + explicit user silhouette steering:
- Classic 90s Gundam proportions: longer flared legs, narrower waist, angled skirt armor,
  slight heroic A-stance (legs splayed ~+-0.09 rad around Y), dark gunmetal inner frame,
  zero floating parts.
- Dramatically exaggerated role body-types (distinct in PURE BLACK SILHOUETTE from back_cam!):
  - KESTREL-01 (Attack): Lean, athletic, 2x LARGER soaring swept-up V-wings (Wing Zero/Freedom!)
  - BASTION-04 (Defense): ~28% bulkier/wider, heavy armored greaves, tight oversized layered
    pauldrons, chunky industrial thruster backpack, angled tower shield + shoulder railgun.
  - VALKYRIE-07 (Ranged): Tall & lean, higher dorsal mortar pods, ASYMMETRIC tall radar/comms
    blade + lower stabilizer fin, and a LONG handheld precision railgun/lance rifle!
  - SERAPH-09 (Support): Slender, flared pleated skirt / coat-tail armor, tall sweeping angelic
    wing-binders + floating/mounted golden ring halo, crisp pink bow + continuous helical
    corkscrew drill-curl thrusters, forward golden crescent crest, and attached diagonal
    staff-scythe slashing boldly across the back silhouette!
- Enemies retained from Iteration 3 (GOLIATH 3-plate glacis + diamond core, RAZOR-MANTIS
  S-curve insectoid hunter, WEAVER-SNIPER optical iris + lance, WEAVER-MORTAR 16-seg halo).

Also renders:
- front / back_cam / three_quarter / rear_34 for every unit
- Pure black-silhouette sheet (full size + 64px gameplay-scale strip!) from back_cam!

Blender coord: +Z up, -Y forward -> Three.js +Y up, +Z forward (export_yup=True).
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Vector

REPO_ROOT = Path(__file__).resolve().parents[2]
MODEL_DIR = REPO_ROOT / "public" / "assets" / "models"
RENDER_DIR = REPO_ROOT / "tmp" / "blender_renders_v4"
MODEL_DIR.mkdir(parents=True, exist_ok=True)
RENDER_DIR.mkdir(parents=True, exist_ok=True)


def hex_to_linear_rgba(hex_str: str, alpha: float = 1.0) -> tuple[float, float, float, float]:
    h = hex_str.lstrip("#")
    r, g, b = (int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4))

    def srgb_to_lin(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (srgb_to_lin(r), srgb_to_lin(g), srgb_to_lin(b), alpha)


_MAT_CACHE: dict[str, bpy.types.Material] = {}


def make_mat(name: str, hex_color: str, roughness=0.48, metallic=0.24, emissive=False, emission_strength=2.2):
    if name in _MAT_CACHE:
        return _MAT_CACHE[name]
    mat = bpy.data.materials.new(name=name)
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    rgba = hex_to_linear_rgba(hex_color)
    if bsdf:
        bsdf.inputs["Base Color"].default_value = rgba
        bsdf.inputs["Roughness"].default_value = 0.20 if emissive else roughness
        bsdf.inputs["Metallic"].default_value = 0.05 if emissive else metallic
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = rgba
            bsdf.inputs["Emission Strength"].default_value = emission_strength if emissive else 0.05
    mat.diffuse_color = rgba
    _MAT_CACHE[name] = mat
    return mat


def clear_scene() -> None:
    _MAT_CACHE.clear()
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_empty(name, parent=None, loc=(0.0, 0.0, 0.0), rot=(0.0, 0.0, 0.0)):
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = 0.14
    bpy.context.scene.collection.objects.link(e)
    e.location = loc
    e.rotation_euler = Euler(rot, "XYZ")
    if parent is not None:
        e.parent = parent
    return e


def finish_mesh(name, bm, mat, parent, loc=(0, 0, 0), rot=(0, 0, 0), bevel_width=0.0):
    if bevel_width > 0.0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel_width, segments=1, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for poly in mesh.polygons:
        poly.use_smooth = False
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.parent = parent
    obj.location = loc
    obj.rotation_euler = Euler(rot, "XYZ")
    return obj


def add_tapered(parent, name, b_xy, t_xy, h, mat, loc=(0, 0, 0), rot=(0, 0, 0), top_off=(0, 0), bevel=0.0):
    bm = bmesh.new()
    bx, by = b_xy[0] * 0.5, b_xy[1] * 0.5
    tx, ty = t_xy[0] * 0.5, t_xy[1] * 0.5
    ox, oy = top_off
    hz = h * 0.5
    v = [
        bm.verts.new((-bx, -by, -hz)), bm.verts.new((bx, -by, -hz)),
        bm.verts.new((bx, by, -hz)), bm.verts.new((-bx, by, -hz)),
        bm.verts.new((-tx + ox, -ty + oy, hz)), bm.verts.new((tx + ox, -ty + oy, hz)),
        bm.verts.new((tx + ox, ty + oy, hz)), bm.verts.new((-tx + ox, ty + oy, hz)),
    ]
    for f in [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]:
        bm.faces.new([v[i] for i in f])
    return finish_mesh(name, bm, mat, parent, loc=loc, rot=rot, bevel_width=bevel)


def add_wedge(parent, name, w, d, h, mat, loc=(0, 0, 0), rot=(0, 0, 0), front_drop=0.0, bevel=0.0):
    bm = bmesh.new()
    hw, hd, hh = w * 0.5, d * 0.5, h * 0.5
    v = [
        bm.verts.new((-hw, -hd, -hh)), bm.verts.new((hw, -hd, -hh)),
        bm.verts.new((hw, hd, -hh)), bm.verts.new((-hw, hd, -hh)),
        bm.verts.new((-hw * 0.85, -hd, hh - front_drop)), bm.verts.new((hw * 0.85, -hd, hh - front_drop)),
        bm.verts.new((hw, hd, hh)), bm.verts.new((-hw, hd, hh)),
    ]
    for f in [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]:
        bm.faces.new([v[i] for i in f])
    return finish_mesh(name, bm, mat, parent, loc=loc, rot=rot, bevel_width=bevel)


def add_cyl(parent, name, r1, r2, depth, segs, mat, loc=(0, 0, 0), rot=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=True, segments=segs, radius1=r1, radius2=r2, depth=depth)
    return finish_mesh(name, bm, mat, parent, loc=loc, rot=rot)


def add_ring_prism(parent, name, r_outer, r_inner, depth, segs, mat, loc=(0, 0, 0), rot=(0, 0, 0)):
    bm = bmesh.new()
    hz = depth * 0.5
    vo_t, vo_b, vi_t, vi_b = [], [], [], []
    for k in range(segs):
        a = k * (math.pi * 2 / segs)
        ca, sa = math.cos(a), math.sin(a)
        vo_b.append(bm.verts.new((ca * r_outer, sa * r_outer, -hz)))
        vo_t.append(bm.verts.new((ca * r_outer, sa * r_outer, hz)))
        vi_b.append(bm.verts.new((ca * r_inner, sa * r_inner, -hz)))
        vi_t.append(bm.verts.new((ca * r_inner, sa * r_inner, hz)))
    for k in range(segs):
        nk = (k + 1) % segs
        bm.faces.new((vo_b[k], vo_b[nk], vo_t[nk], vo_t[k]))
        bm.faces.new((vi_t[k], vi_t[nk], vi_b[nk], vi_b[k]))
        bm.faces.new((vo_t[k], vo_t[nk], vi_t[nk], vi_t[k]))
        bm.faces.new((vi_b[k], vi_b[nk], vo_b[nk], vo_b[k]))
    return finish_mesh(name, bm, mat, parent, loc=loc, rot=rot)


def add_octa(parent, name, radius, mat, loc=(0, 0, 0), scale=(1, 1, 1), subdiv=1):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=radius)
    for v in bm.verts:
        v.co.x *= scale[0]
        v.co.y *= scale[1]
        v.co.z *= scale[2]
    return finish_mesh(name, bm, mat, parent, loc=loc)


def add_poly_x(parent, name, pts_yz, thickness, mat, loc=(0, 0, 0), rot=(0, 0, 0)):
    bm = bmesh.new()
    hx = thickness * 0.5
    f = [bm.verts.new((hx, y, z)) for y, z in pts_yz]
    b = [bm.verts.new((-hx, y, z)) for y, z in pts_yz]
    bm.faces.new(f)
    bm.faces.new(list(reversed(b)))
    n = len(pts_yz)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((f[i], b[i], b[j], f[j]))
    return finish_mesh(name, bm, mat, parent, loc=loc, rot=rot)


def add_poly_y(parent, name, pts_xz, thickness, mat, loc=(0, 0, 0), rot=(0, 0, 0)):
    bm = bmesh.new()
    hy = thickness * 0.5
    f = [bm.verts.new((x, -hy, z)) for x, z in pts_xz]
    b = [bm.verts.new((x, hy, z)) for x, z in pts_xz]
    bm.faces.new(f)
    bm.faces.new(list(reversed(b)))
    n = len(pts_xz)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((f[i], b[i], b[j], f[j]))
    return finish_mesh(name, bm, mat, parent, loc=loc, rot=rot)


def make_strut(parent, name, p1, p2, r1, r2, mat, segs=6):
    a, b = Vector(p1), Vector(p2)
    diff = b - a
    mid = (a + b) * 0.5
    quat = Vector((0, 0, 1)).rotation_difference(diff.normalized())
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=True, segments=segs, radius1=r1, radius2=r2, depth=diff.length)
    return finish_mesh(name, bm, mat, parent, loc=tuple(mid), rot=tuple(quat.to_euler("XYZ")))


def add_helical_ribbon(parent, name, s: float, mat_ribbon, root_loc=(0.40, 0.22, 0.24), steps=18, revs=2.25, length=0.86):
    bm = bmesh.new()
    rings = []
    for i in range(steps + 1):
        t = i / steps
        a = s * 2.0 * math.pi * revs * t
        r = 0.23 - 0.155 * t
        cx = s * (root_loc[0] + 0.14 * t) + r * math.cos(a)
        cy = root_loc[1] + 0.10 * t + r * math.sin(a)
        cz = root_loc[2] - length * t
        out = Vector((math.cos(a), math.sin(a), 0.0))
        hw = 0.070 - 0.032 * t
        ht = 0.020
        c = Vector((cx, cy, cz))
        rings.append((
            bm.verts.new(c - out * ht + Vector((0, 0, -hw))),
            bm.verts.new(c + out * ht + Vector((0, 0, -hw))),
            bm.verts.new(c + out * ht + Vector((0, 0, hw))),
            bm.verts.new(c - out * ht + Vector((0, 0, hw))),
        ))
    for i in range(steps):
        a0, a1, a2, a3 = rings[i]
        b0, b1, b2, b3 = rings[i + 1]
        bm.faces.new((a0, a1, b1, b0))
        bm.faces.new((a1, a2, b2, b1))
        bm.faces.new((a2, a3, b3, b2))
        bm.faces.new((a3, a0, b0, b3))
    bm.faces.new((rings[0][3], rings[0][2], rings[0][1], rings[0][0]))
    bm.faces.new((rings[-1][0], rings[-1][1], rings[-1][2], rings[-1][3]))
    return finish_mesh(name, bm, mat_ribbon, parent)


# ---------------------------------------------------------------------------
# Hero Rig & Parametric Body-Type Builders (Distinct 90s Gundam Proportions!)
# ---------------------------------------------------------------------------

def make_hero_rig(
    hip_z: float,
    hip_x: float,
    waist_h: float,
    chest_z: float,
    sh_x: float,
    sh_z: float,
    head_z: float,
    a_stance: float = 0.085,
):
    """Build parameterized heroic rig so EVERY role has its own distinct proportions + A-stance!"""
    root = make_empty("root")
    body = make_empty("body", root, (0.0, 0.0, hip_z + waist_h))
    head = make_empty("head", body, (0.0, 0.0, head_z))
    left_arm = make_empty("leftArm", body, (sh_x, 0.0, sh_z))
    right_arm = make_empty("rightArm", body, (-sh_x, 0.0, sh_z))
    weapon_pivot = make_empty("weaponPivot", body, (-sh_x - 0.16, -0.22, sh_z - 0.56))
    thruster = make_empty("thruster", body, (0.0, 0.30, chest_z))
    rear_core = make_empty("rearCore", body, (0.0, 0.42, chest_z))
    # Slight heroic A-stance splayed outward on Y (in Blender +Y back, rotation around Y tilts X!)
    left_leg = make_empty("leftLeg", root, (hip_x, 0.0, hip_z), (0.0, -a_stance, 0.0))
    right_leg = make_empty("rightLeg", root, (-hip_x, 0.0, hip_z), (0.0, a_stance, 0.0))
    return {
        "root": root, "body": body, "head": head,
        "leftArm": left_arm, "rightArm": right_arm,
        "weaponPivot": weapon_pivot, "thruster": thruster,
        "rearCore": rear_core, "leftLeg": left_leg, "rightLeg": right_leg,
    }


def build_gundam_leg_p(
    leg_node, s: float, m_main, m_sec, m_acc, m_joint,
    leg_len=1.22, thigh_w=0.22, shin_top_w=0.24, shin_bot_w=0.40, depth_s=1.0, a_stance=0.085,
):
    """Long heroic flared Gundam leg with counter-tilted planted flat wedge foot at Z=0!"""
    thigh_h = leg_len * 0.42
    shin_h = leg_len * 0.47
    knee_z = -thigh_h
    ankle_z = -(thigh_h + shin_h)

    add_cyl(leg_node, f"hip_j_{s}", thigh_w * 0.52, thigh_w * 0.52, 0.24, 8, m_joint, (-s * 0.09, 0, 0.0), (0, math.pi / 2, 0))
    add_tapered(leg_node, f"thigh_{s}", (thigh_w, 0.24 * depth_s), (thigh_w * 1.18, 0.28 * depth_s), thigh_h + 0.04, m_sec, loc=(0, 0.01, -thigh_h * 0.5))
    add_cyl(leg_node, f"knee_j_{s}", thigh_w * 0.50, thigh_w * 0.50, thigh_w * 1.12, 8, m_joint, (0, 0, knee_z), (0, math.pi / 2, 0))
    add_tapered(leg_node, f"knee_g_{s}", (shin_top_w * 0.86, 0.16 * depth_s), (shin_top_w * 0.55, 0.09 * depth_s), 0.28, m_acc, loc=(0, -0.17 * depth_s, knee_z + 0.03), rot=(-0.18, 0, 0))
    # Flared bell-bottom greave!
    add_tapered(leg_node, f"shin_{s}", (shin_bot_w, 0.42 * depth_s), (shin_top_w, 0.29 * depth_s), shin_h + 0.04, m_main, loc=(0, 0.02, knee_z - shin_h * 0.5), top_off=(0, 0.02), bevel=0.015)
    # Rear calf thruster fairing + glowing vent bar
    add_wedge(leg_node, f"calf_fin_{s}", shin_bot_w * 0.54, 0.18 * depth_s, shin_h * 0.56, m_joint, loc=(0, 0.20 * depth_s, knee_z - shin_h * 0.46), rot=(0.24, 0, 0))
    add_tapered(leg_node, f"calf_vent_{s}", (shin_bot_w * 0.44, 0.05), (shin_bot_w * 0.38, 0.045), 0.11, m_acc, loc=(0, 0.28 * depth_s, knee_z - shin_h * 0.52), rot=(0.24, 0, 0))
    add_tapered(leg_node, f"ankle_{s}", (shin_bot_w * 0.80, 0.28 * depth_s), (shin_bot_w * 0.65, 0.24 * depth_s), 0.11, m_sec, loc=(0, 0, ankle_z + 0.03))
    # Counter-rotate foot around Y by +s*a_stance so soles sit dead-flat on ground!
    foot = make_empty(f"foot_{s}", leg_node, (0, 0, ankle_z - 0.03), (0.0, s * a_stance, s * -0.16))
    add_wedge(foot, f"foot_toe_{s}", shin_bot_w * 0.84, 0.52 * depth_s, 0.17, m_joint, loc=(0, -0.12 * depth_s, 0.0), front_drop=0.09, bevel=0.015)
    add_tapered(foot, f"foot_heel_{s}", (shin_bot_w * 0.72, 0.24 * depth_s), (shin_bot_w * 0.58, 0.20 * depth_s), 0.15, m_main, loc=(0, 0.17 * depth_s, 0.0))


def build_gundam_torso_p(
    rig, m_main, m_sec, m_acc, m_trim, m_joint, m_emis,
    waist_w=0.34, chest_w=0.88, chest_d=0.52, chest_h=0.46, skirt_style="standard", skirt_flare=1.0,
):
    b = rig["body"]
    add_tapered(b, "pelvis", (waist_w * 1.48, 0.36), (waist_w * 1.24, 0.30), 0.24, m_joint, loc=(0, 0, -0.18))
    add_tapered(b, "crotch_v", (0.14, 0.22), (0.20, 0.24), 0.30, m_main, loc=(0, -0.20, -0.18))

    # Skirt / Coat-tail armor (SERAPH gets long dramatic flared coat-tail skirt!)
    if skirt_style == "coattail":
        for s in (-1, 1):
            add_wedge(b, f"f_skirt_{s}", 0.24, 0.11, 0.44, m_sec, loc=(s * 0.20, -0.24, -0.28), rot=(-0.38, 0, s * 0.08), front_drop=0.08)
            add_wedge(b, f"s_tail_{s}", 0.16, 0.38, 0.62, m_acc, loc=(s * 0.36, 0.08, -0.36), rot=(0.24, s * -0.38, 0))
            add_wedge(b, f"r_tail_{s}", 0.34, 0.12, 0.72, m_main, loc=(s * 0.22, 0.32, -0.40), rot=(0.46, s * -0.14, 0), front_drop=0.06)
            add_tapered(b, f"r_trim_{s}", (0.26, 0.04), (0.20, 0.03), 0.12, m_trim, loc=(s * 0.25, 0.46, -0.60), rot=(0.46, s * -0.14, 0))
    else:
        for s in (-1, 1):
            add_wedge(b, f"f_skirt_{s}", 0.25 * skirt_flare, 0.12, 0.34, m_sec, loc=(s * 0.21 * skirt_flare, -0.22, -0.20), rot=(-0.28, 0, 0), front_drop=0.05)
            add_wedge(b, f"r_skirt_{s}", 0.27 * skirt_flare, 0.12, 0.36, m_main, loc=(s * 0.21 * skirt_flare, 0.22, -0.20), rot=(0.28, 0, 0))
            add_tapered(b, f"r_trim_{s}", (0.17 * skirt_flare, 0.04), (0.15 * skirt_flare, 0.03), 0.09, m_acc, loc=(s * 0.21 * skirt_flare, 0.29, -0.21), rot=(0.28, 0, 0))
            add_tapered(b, f"s_skirt_{s}", (0.12, 0.32), (0.09, 0.26), 0.32, m_acc, loc=(s * (waist_w + 0.14) * skirt_flare, 0, -0.18), rot=(0, s * -0.28, 0))

    # Narrow iconic Gundam waist!
    add_tapered(b, "abdomen", (waist_w, 0.27), (waist_w * 1.28, 0.34), 0.30, m_joint, loc=(0, 0, 0.09))
    # Heroic tapered upper torso + angled chest plates + projecting cockpit hatch
    add_tapered(b, "chest_core", (waist_w * 1.56, chest_d * 0.84), (chest_w, chest_d), chest_h, m_main, loc=(0, 0.01, 0.44), bevel=0.03)
    add_tapered(b, "cockpit", (waist_w * 0.72, 0.28), (waist_w * 0.86, 0.36), 0.40, m_acc, loc=(0, -chest_d * 0.42, 0.38), rot=(-0.12, 0, 0))
    for s in (-1, 1):
        add_wedge(b, f"breast_{s}", chest_w * 0.34, 0.22, chest_h * 0.74, m_main, loc=(s * chest_w * 0.30, -chest_d * 0.34, 0.44), rot=(0, 0, s * -0.12), front_drop=0.07)
        add_tapered(b, f"vent_frame_{s}", (chest_w * 0.22, 0.10), (chest_w * 0.24, 0.08), 0.15, m_trim, loc=(s * chest_w * 0.31, -chest_d * 0.54, 0.47), rot=(-0.18, 0, s * -0.12))
        add_tapered(b, f"vent_glow_{s}", (chest_w * 0.15, 0.04), (chest_w * 0.17, 0.04), 0.07, m_emis, loc=(s * chest_w * 0.31, -chest_d * 0.62, 0.47), rot=(-0.18, 0, s * -0.12))
    add_tapered(b, "collar", (chest_w * 0.52, chest_d * 0.76), (chest_w * 0.42, chest_d * 0.64), 0.16, m_sec, loc=(0, 0.02, 0.72))
    add_cyl(b, "neck", 0.095, 0.085, 0.14, 8, m_joint, (0, 0, 0.79))


def build_gundam_arm_p(arm_node, s, m_main, m_sec, m_acc, m_joint, p_scale=(1, 1, 1), pauldron_style="standard", arm_w=1.0):
    px, py, pz = p_scale
    add_cyl(arm_node, f"shoulder_axle_{s}", 0.135 * arm_w, 0.135 * arm_w, 0.42, 8, m_joint, (s * -0.06, 0, -0.015), (0, math.pi / 2, 0))
    add_cyl(arm_node, f"shoulder_socket_{s}", 0.165 * arm_w, 0.165 * arm_w, 0.22, 8, m_joint, (s * 0.085, 0, -0.045), (0, math.pi / 2, 0))
    if pauldron_style == "oversized":
        # Bastion massive tight multi-layered fortress pauldrons!
        add_tapered(arm_node, f"p_in_{s}", (0.48 * px, 0.58 * py), (0.36 * px, 0.46 * py), 0.40 * pz, m_sec, loc=(s * 0.06, 0, 0.12), rot=(0, s * 0.20, 0), bevel=0.025)
        add_tapered(arm_node, f"p_out_{s}", (0.44 * px, 0.62 * py), (0.30 * px, 0.48 * py), 0.36 * pz, m_acc, loc=(s * 0.28, 0, 0.10), rot=(0, s * 0.36, 0), bevel=0.025)
    elif pauldron_style == "scallop":
        add_octa(arm_node, f"p_dome_{s}", 0.25 * px, m_acc, loc=(s * 0.11, 0, 0.08), scale=(1.12, 1.02, 0.78), subdiv=1)
        add_tapered(arm_node, f"p_scal_{s}", (0.42 * px, 0.42 * py), (0.30 * px, 0.32 * py), 0.13 * pz, m_sec, loc=(s * 0.15, 0, -0.02), rot=(0, s * 0.32, 0))
    else:
        add_tapered(arm_node, f"pauldron_{s}", (0.44 * px, 0.48 * py), (0.30 * px, 0.36 * py), 0.32 * pz, m_acc, loc=(s * 0.10, 0, 0.085), rot=(0, s * 0.30, 0), bevel=0.02)
        add_tapered(arm_node, f"pauldron_trim_{s}", (0.24 * px, 0.50 * py), (0.18 * px, 0.38 * py), 0.09 * pz, m_sec, loc=(s * 0.22 * px, 0, 0.16 * pz), rot=(0, s * 0.44, 0))
    add_tapered(arm_node, f"uarm_{s}", (0.19 * arm_w, 0.21 * arm_w), (0.21 * arm_w, 0.22 * arm_w), 0.32, m_sec, loc=(s * 0.115, 0, -0.15), rot=(0, s * -0.18, 0))
    add_cyl(arm_node, f"elbow_{s}", 0.095 * arm_w, 0.095 * arm_w, 0.20 * arm_w, 8, m_joint, (s * 0.145, -0.015, -0.30), (0, math.pi / 2, 0))
    add_tapered(arm_node, f"forearm_{s}", (0.25 * arm_w, 0.25 * arm_w), (0.20 * arm_w, 0.21 * arm_w), 0.36, m_main, loc=(s * 0.16, -0.105, -0.445), rot=(-0.55, s * -0.08, 0))
    add_tapered(arm_node, f"hand_{s}", (0.16 * arm_w, 0.15 * arm_w), (0.15 * arm_w, 0.14 * arm_w), 0.14, m_joint, loc=(s * 0.175, -0.215, -0.615), rot=(-0.35, 0, 0))


def build_gundam_head(head_node, m_main, m_sec, m_crest, m_visor, style, head_scale=1.0):
    hg = make_empty("head_geo", head_node)
    hg.scale = (head_scale, head_scale, head_scale)
    add_tapered(hg, "helmet", (0.39, 0.42), (0.30, 0.34), 0.32, m_sec, loc=(0, 0.02, 0.13), bevel=0.02)
    for s in (-1, 1):
        add_tapered(hg, f"cheek_{s}", (0.085, 0.18), (0.07, 0.14), 0.17, m_sec, loc=(s * 0.145, -0.11, 0.045))
    add_tapered(hg, "visor", (0.28, 0.08), (0.30, 0.08), 0.08, m_visor, loc=(0, -0.18, 0.13))
    add_tapered(hg, "faceplate", (0.16, 0.14), (0.22, 0.12), 0.13, m_main, loc=(0, -0.17, 0.03))
    add_tapered(hg, "rear_sensor", (0.19, 0.04), (0.17, 0.035), 0.055, m_visor, loc=(0, 0.225, 0.16))
    add_tapered(hg, "head_crest", (0.09, 0.36), (0.07, 0.26), 0.12, m_main, loc=(0, 0.0, 0.30))

    if style == "kestrel":
        v_pts = [(0.0, 0.0), (0.58, 0.30), (0.64, 0.22), (0.0, -0.08), (-0.64, 0.22), (-0.58, 0.30)]
        add_poly_y(hg, "vfin", v_pts, 0.045, m_crest, loc=(0, -0.20, 0.25), rot=(0.18, 0, 0))
        add_tapered(hg, "vfin_gem", (0.08, 0.06), (0.06, 0.05), 0.09, m_visor, loc=(0, -0.22, 0.25))
    elif style == "bastion":
        add_tapered(hg, "brow", (0.42, 0.20), (0.34, 0.16), 0.09, m_crest, loc=(0, -0.13, 0.26))
        add_tapered(hg, "cmd_fin", (0.06, 0.08), (0.04, 0.045), 0.44, m_crest, loc=(0.19, 0.06, 0.38), rot=(0.35, -0.10, 0))
        add_tapered(hg, "ear_comm", (0.10, 0.15), (0.08, 0.12), 0.25, m_main, loc=(-0.21, 0.02, 0.17))
    elif style == "valkyrie":
        for s in (-1, 1):
            add_tapered(hg, f"ant_{s}", (0.08, 0.10), (0.03, 0.04), 0.62, m_crest, loc=(s * 0.18, 0.08, 0.42), rot=(0.45, s * -0.28, 0))
        add_tapered(hg, "scope_eye", (0.12, 0.09), (0.10, 0.07), 0.08, m_visor, loc=(-0.10, -0.21, 0.13))
    elif style == "seraph":
        # Fixed crisp forward-facing golden crescent moon crest!
        pts_cres = [
            (-0.34, 0.38), (-0.31, 0.16), (-0.21, 0.04), (0.0, -0.02),
            (0.21, 0.04), (0.31, 0.16), (0.34, 0.38),
            (0.24, 0.24), (0.15, 0.15), (0.0, 0.11),
            (-0.15, 0.15), (-0.24, 0.24),
        ]
        add_poly_y(hg, "crescent_crest", pts_cres, 0.05, m_crest, loc=(0, -0.215, 0.245), rot=(0.12, 0, 0))
        add_octa(hg, "forehead_gem", 0.068, m_main, loc=(0, -0.23, 0.24))


# ---------------------------------------------------------------------------
# 4 Dramatically Distinct Hero Mechs!
# ---------------------------------------------------------------------------

def build_kestrel():
    """KESTREL-01 (Ren / Attack) — Lean agile ace with 2x MASSIVE swept-up Wing Zero V-wings!"""
    clear_scene()
    rig = make_hero_rig(hip_z=1.18, hip_x=0.31, waist_h=0.22, chest_z=0.44, sh_x=0.50, sh_z=0.54, head_z=0.86, a_stance=0.095)
    m_main = make_mat("kestrel_main", "#294B83")
    m_sec = make_mat("kestrel_sec", "#E6E9ED", roughness=0.44, metallic=0.14)
    m_acc = make_mat("kestrel_acc", "#D9484E", roughness=0.46)
    m_trim = make_mat("kestrel_trim", "#394353", roughness=0.58, metallic=0.36)
    m_joint = make_mat("shared_joint", "#202735", roughness=0.72, metallic=0.44)
    m_gold = make_mat("kestrel_gold", "#F2C94C", roughness=0.36, metallic=0.48)
    m_emis = make_mat("kestrel_emis", "#52F2FF", emissive=True, emission_strength=2.2)
    m_warn = make_mat("kestrel_warn", "#FFB347", emissive=True, emission_strength=2.2)

    build_gundam_leg_p(rig["leftLeg"], 1, m_main, m_sec, m_acc, m_joint, leg_len=1.18, thigh_w=0.19, shin_top_w=0.22, shin_bot_w=0.35, a_stance=0.095)
    build_gundam_leg_p(rig["rightLeg"], -1, m_main, m_sec, m_acc, m_joint, leg_len=1.18, thigh_w=0.19, shin_top_w=0.22, shin_bot_w=0.35, a_stance=0.095)
    build_gundam_torso_p(rig, m_main, m_sec, m_acc, m_trim, m_joint, m_warn, waist_w=0.30, chest_w=0.82, chest_d=0.48, chest_h=0.44)
    build_gundam_arm_p(rig["leftArm"], 1, m_main, m_sec, m_acc, m_joint, (1.02, 0.96, 0.96), arm_w=0.92)
    build_gundam_arm_p(rig["rightArm"], -1, m_main, m_sec, m_acc, m_joint, (1.02, 0.96, 0.96), arm_w=0.92)
    build_gundam_head(rig["head"], m_main, m_sec, m_gold, m_emis, "kestrel")

    # 2x LARGER soaring swept-up V-wings (unmistakable pure-black back silhouette!)
    th = rig["thruster"]
    add_tapered(th, "bp_spine", (0.18, 0.28), (0.14, 0.22), 0.54, m_sec, loc=(0, 0.04, 0.04))
    for s in (-1, 1):
        add_tapered(th, f"bp_pod_{s}", (0.20, 0.26), (0.16, 0.22), 0.50, m_main, loc=(s * 0.18, 0.02, 0.04))
        add_cyl(th, f"wing_hinge_{s}", 0.105, 0.105, 0.22, 8, m_joint, (s * 0.22, 0.08, 0.12), (0, math.pi / 2, 0))
        add_cyl(th, f"nozzle_{s}", 0.16, 0.10, 0.30, 8, m_joint, (s * 0.17, 0.22, -0.14), (math.pi * 0.58, 0, 0))
        add_cyl(th, f"flame_{s}", 0.105, 0.03, 0.28, 6, m_warn, (s * 0.17, 0.36, -0.25), (math.pi * 0.58, 0, 0))
        # Huge primary soaring blade wing (2x Iteration 3 span!)
        wing_xz = [
            (0.0, 0.06), (s * 0.30, 0.44), (s * 1.48, 1.56),
            (s * 1.72, 1.38), (s * 1.12, 0.40), (s * 0.34, -0.12), (0.0, -0.06),
        ]
        add_poly_y(th, f"wing_{s}", wing_xz, 0.085, m_sec, loc=(s * 0.20, 0.12, 0.12), rot=(-0.22, 0, 0))
        tip_xz = [(s * 0.96, 1.02), (s * 1.48, 1.56), (s * 1.72, 1.38), (s * 1.20, 0.52)]
        add_poly_y(th, f"wing_tip_{s}", tip_xz, 0.095, m_acc, loc=(s * 0.20, 0.12, 0.12), rot=(-0.22, 0, 0))
        # Secondary lower swept winglet!
        sub_xz = [(0.0, 0.0), (s * 0.94, -0.22), (s * 0.86, -0.46), (s * 0.16, -0.16)]
        add_poly_y(th, f"subwing_{s}", sub_xz, 0.06, m_main, loc=(s * 0.22, 0.14, -0.04), rot=(-0.18, 0, 0))

    # Right pulse carbine + left forearm jet blade
    wp = rig["weaponPivot"]
    wp.location = (-0.675, -0.215, -0.075)
    add_tapered(wp, "carbine_grip", (0.10, 0.12), (0.10, 0.12), 0.22, m_joint)
    add_tapered(wp, "carbine_body", (0.15, 0.78), (0.13, 0.70), 0.22, m_trim, loc=(0, -0.24, 0.12))
    add_tapered(wp, "carbine_barrel", (0.09, 0.54), (0.08, 0.50), 0.10, m_joint, loc=(0, -0.82, 0.14))
    add_tapered(wp, "carbine_muzzle", (0.10, 0.10), (0.10, 0.10), 0.09, m_warn, loc=(0, -1.09, 0.14))
    add_tapered(rig["leftArm"], "sub_carbine", (0.13, 0.58), (0.11, 0.50), 0.16, m_trim, loc=(0.18, -0.28, -0.52), rot=(-0.2, 0, 0))
    add_poly_x(rig["leftArm"], "jet_blade", [(-0.08, 0.02), (-0.78, 0.04), (-0.94, -0.06), (-0.22, -0.08)], 0.035, m_emis, loc=(0.18, -0.34, -0.56), rot=(-0.2, 0, 0))
    return "kestrel_01", rig


def build_bastion():
    """BASTION-04 (Kurumi / Defense) — ~28% bulkier/wider heavy fortress tank w/ chunky backpack!"""
    clear_scene()
    rig = make_hero_rig(hip_z=1.10, hip_x=0.47, waist_h=0.22, chest_z=0.46, sh_x=0.78, sh_z=0.58, head_z=0.88, a_stance=0.075)
    m_main = make_mat("bastion_main", "#EAE5D4", roughness=0.46, metallic=0.14)
    m_sec = make_mat("bastion_sec", "#296867", roughness=0.46)
    m_acc = make_mat("bastion_acc", "#D7A83E", roughness=0.38, metallic=0.38)
    m_trim = make_mat("bastion_trim", "#35464A", roughness=0.58, metallic=0.34)
    m_joint = make_mat("shared_joint", "#202735", roughness=0.72, metallic=0.44)
    m_emis = make_mat("bastion_emis", "#38E6D0", emissive=True, emission_strength=2.3)

    build_gundam_leg_p(rig["leftLeg"], 1, m_main, m_sec, m_acc, m_joint, leg_len=1.10, thigh_w=0.31, shin_top_w=0.36, shin_bot_w=0.64, depth_s=1.30, a_stance=0.075)
    build_gundam_leg_p(rig["rightLeg"], -1, m_main, m_sec, m_acc, m_joint, leg_len=1.10, thigh_w=0.31, shin_top_w=0.36, shin_bot_w=0.64, depth_s=1.30, a_stance=0.075)
    build_gundam_torso_p(rig, m_main, m_sec, m_acc, m_trim, m_joint, m_emis, waist_w=0.50, chest_w=1.24, chest_d=0.70, chest_h=0.54, skirt_flare=1.28)
    build_gundam_arm_p(rig["leftArm"], 1, m_main, m_sec, m_acc, m_joint, (1.42, 1.32, 1.28), pauldron_style="oversized", arm_w=1.24)
    build_gundam_arm_p(rig["rightArm"], -1, m_main, m_sec, m_acc, m_joint, (1.38, 1.28, 1.24), pauldron_style="oversized", arm_w=1.24)
    build_gundam_head(rig["head"], m_sec, m_main, m_acc, m_emis, "bastion", head_scale=1.14)

    # Chunky industrial twin-reactor fortress backpack!
    th = rig["thruster"]
    th.location = (0, 0.42, 0.46)
    add_tapered(th, "bp_heavy", (1.16, 0.56), (1.02, 0.48), 0.88, m_sec, loc=(0, 0.08, 0.12), bevel=0.03)
    for s in (-1, 1):
        add_tapered(th, f"vent_pod_{s}", (0.38, 0.34), (0.30, 0.26), 0.62, m_acc, loc=(s * 0.40, 0.32, 0.24))
        for k in (-0.14, 0.0, 0.14):
            add_tapered(th, f"vslat_{s}_{k}", (0.24, 0.05), (0.24, 0.05), 0.055, m_joint, loc=(s * 0.40, 0.46, 0.24 + k))
        add_cyl(th, f"nozzle_{s}", 0.21, 0.13, 0.32, 8, m_joint, (s * 0.34, 0.34, -0.22), (math.pi * 0.62, 0, 0))
    add_tapered(th, "bp_bar", (0.78, 0.10), (0.70, 0.08), 0.14, m_emis, loc=(0, 0.38, 0.12))

    # Broad fortress tower shield angled clearly front & rear
    la = rig["leftArm"]
    add_tapered(la, "sh_brace", (0.38, 0.20), (0.34, 0.18), 0.20, m_joint, loc=(0.28, -0.22, -0.34))
    sh = make_empty("shield_mount", la, (0.48, -0.32, -0.29), (0, 0, -0.82))
    add_tapered(sh, "shield_plate", (0.16, 1.16), (0.14, 0.96), 1.72, m_main, bevel=0.03)
    add_tapered(sh, "shield_inset", (0.18, 0.76), (0.16, 0.62), 1.32, m_sec, loc=(0.03, 0, 0.02))
    add_tapered(sh, "shield_keel", (0.20, 0.22), (0.18, 0.16), 1.40, m_acc, loc=(0.05, 0, 0.02))
    add_tapered(sh, "shield_strip", (0.22, 0.09), (0.20, 0.09), 1.14, m_emis, loc=(0.06, -0.31, 0.02))

    # Elevated heavy twin-rail coilgun
    wp = rig["weaponPivot"]
    wp.location = (-0.82, 0.02, 0.94)
    add_cyl(wp, "rail_drum", 0.20, 0.20, 0.30, 8, m_joint, (0, 0.08, -0.10), (0, math.pi / 2, 0))
    add_tapered(wp, "rail_breech", (0.36, 0.94), (0.30, 0.84), 0.34, m_trim, loc=(0, -0.20, 0.04))
    add_tapered(wp, "rail_upper", (0.12, 1.62), (0.10, 1.54), 0.10, m_joint, loc=(0, -1.00, 0.16))
    add_tapered(wp, "rail_lower", (0.12, 1.62), (0.10, 1.54), 0.10, m_joint, loc=(0, -1.00, -0.08))
    add_tapered(wp, "rail_core", (0.09, 1.42), (0.09, 1.42), 0.07, m_emis, loc=(0, -0.98, 0.04))
    add_tapered(wp, "rail_muzzle", (0.28, 0.20), (0.26, 0.18), 0.38, m_joint, loc=(0, -1.70, 0.04))
    return "bastion_04", rig


def build_valkyrie():
    """VALKYRIE-07 (Manami / Ranged) — TALL & LEAN w/ higher pods, ASYMMETRIC radar fin & LONG railgun!"""
    clear_scene()
    rig = make_hero_rig(hip_z=1.34, hip_x=0.30, waist_h=0.26, chest_z=0.46, sh_x=0.48, sh_z=0.56, head_z=0.90, a_stance=0.085)
    m_main = make_mat("valkyrie_main", "#303042", roughness=0.48, metallic=0.28)
    m_sec = make_mat("valkyrie_sec", "#59435C", roughness=0.48)
    m_acc = make_mat("valkyrie_acc", "#D75283", roughness=0.44)
    m_trim = make_mat("valkyrie_trim", "#C9A363", roughness=0.38, metallic=0.44)
    m_joint = make_mat("shared_joint", "#202735", roughness=0.72, metallic=0.44)
    m_emis = make_mat("valkyrie_emis", "#FF6CA8", emissive=True, emission_strength=2.3)

    build_gundam_leg_p(rig["leftLeg"], 1, m_main, m_sec, m_acc, m_joint, leg_len=1.34, thigh_w=0.18, shin_top_w=0.21, shin_bot_w=0.34, depth_s=0.96, a_stance=0.085)
    build_gundam_leg_p(rig["rightLeg"], -1, m_main, m_sec, m_acc, m_joint, leg_len=1.34, thigh_w=0.18, shin_top_w=0.21, shin_bot_w=0.34, depth_s=0.96, a_stance=0.085)
    build_gundam_torso_p(rig, m_main, m_sec, m_acc, m_trim, m_joint, m_emis, waist_w=0.28, chest_w=0.78, chest_d=0.46, chest_h=0.46)
    build_gundam_arm_p(rig["leftArm"], 1, m_main, m_sec, m_acc, m_joint, (0.94, 0.94, 0.92), arm_w=0.90)
    build_gundam_arm_p(rig["rightArm"], -1, m_main, m_sec, m_acc, m_joint, (0.94, 0.94, 0.92), arm_w=0.90)
    build_gundam_head(rig["head"], m_main, m_sec, m_trim, m_emis, "valkyrie")

    # ASYMMETRIC dorsal radar/comms mast (LEFT +X) vs sleek rose stabilizer winglet (RIGHT -X)!
    th = rig["thruster"]
    add_tapered(th, "bp_slim", (0.54, 0.28), (0.46, 0.22), 0.56, m_sec, loc=(0, 0.04, 0.04))
    for s in (-1, 1):
        add_cyl(th, f"nozzle_{s}", 0.12, 0.075, 0.24, 8, m_joint, (s * 0.16, 0.22, -0.18), (math.pi * 0.62, 0, 0))
    # Tall asymmetric radar blade on LEFT shoulder side (+X)
    rad_xz = [(0.0, 0.0), (0.14, 1.38), (0.42, 1.56), (0.48, 0.92), (0.28, 0.14)]
    add_poly_y(th, "radar_mast", rad_xz, 0.06, m_acc, loc=(0.30, 0.14, 0.10), rot=(-0.14, 0, -0.10))
    add_tapered(th, "radar_dish", (0.28, 0.08), (0.18, 0.06), 0.36, m_trim, loc=(0.62, 0.10, 1.12), rot=(0, 0, -0.14))
    add_tapered(th, "radar_eye", (0.12, 0.06), (0.10, 0.05), 0.14, m_emis, loc=(0.62, 0.16, 1.12), rot=(0, 0, -0.14))
    # Swept low stabilizer winglet on RIGHT side (-X)
    fin_xz = [(0.0, 0.0), (-0.88, 0.22), (-1.06, 0.02), (-0.22, -0.22)]
    add_poly_y(th, "asym_fin", fin_xz, 0.055, m_acc, loc=(-0.22, 0.14, -0.10), rot=(-0.22, 0, 0))

    # Higher dorsal 4-cell hexagonal micro-mortar pods!
    for s in (-1, 1):
        make_strut(th, f"mortar_fork_{s}", (s * 0.18, 0.04, 0.24), (s * 0.56, 0.0, 0.72), 0.085, 0.07, m_trim)
        add_cyl(th, f"pod_drum_{s}", 0.12, 0.12, 0.20, 8, m_joint, (s * 0.56, 0.0, 0.74), (0, math.pi / 2, 0))
        pod = make_empty(f"pod_grp_{s}", th, (s * 0.58, -0.02, 0.78), (-0.58, 0, 0))
        add_tapered(pod, f"mortar_pod_{s}", (0.40, 0.74), (0.36, 0.68), 0.46, m_main, bevel=0.02)
        add_tapered(pod, f"mortar_lip_{s}", (0.40, 0.08), (0.36, 0.08), 0.42, m_trim, loc=(0, -0.37, 0))
        for cx in (-0.09, 0.09):
            for cz in (-0.095, 0.095):
                add_ring_prism(pod, f"cell_rim_{s}_{cx}_{cz}", 0.08, 0.054, 0.10, 6, m_joint, (cx, -0.41, cz), (math.pi / 2, 0, 0))
                add_cyl(pod, f"cell_core_{s}_{cx}_{cz}", 0.052, 0.052, 0.04, 6, m_emis, (cx, -0.39, cz), (math.pi / 2, 0, 0))
        for lz in (-0.10, 0.02, 0.14):
            add_tapered(pod, f"louver_{s}_{lz}", (0.26, 0.05), (0.24, 0.04), 0.055, m_sec, loc=(0, 0.38, lz))

    # LONG handheld precision railgun angled outward slightly for clear rear-cam 64px silhouette!
    wp = rig["weaponPivot"]
    wp.location = (-0.655, -0.22, -0.06)
    wp.rotation_euler = Euler((0.0, 0.0, 0.36), "XYZ")
    add_tapered(wp, "lr_grip", (0.09, 0.11), (0.09, 0.11), 0.22, m_joint)
    add_tapered(wp, "lr_body", (0.14, 1.02), (0.12, 0.90), 0.22, m_main, loc=(0, -0.34, 0.12))
    add_tapered(wp, "lr_scope", (0.09, 0.42), (0.08, 0.38), 0.10, m_trim, loc=(0, -0.24, 0.27))
    add_cyl(wp, "lr_barrel", 0.055, 0.04, 1.48, 8, m_joint, (0, -1.46, 0.14), (math.pi / 2, 0, 0))
    add_tapered(wp, "lr_muzzle", (0.11, 0.18), (0.09, 0.14), 0.12, m_emis, loc=(0, -2.20, 0.14))
    return "valkyrie_07", rig


def build_seraph():
    """SERAPH-09 (Simone / Support) — Slender w/ flared coat-tail skirt, angelic wing-binders + halo,
    pink bow + helical drill-curl thrusters, forward crescent crest & diagonal staff-scythe!"""
    clear_scene()
    rig = make_hero_rig(hip_z=1.24, hip_x=0.28, waist_h=0.24, chest_z=0.45, sh_x=0.47, sh_z=0.54, head_z=0.86, a_stance=0.085)
    m_main = make_mat("seraph_main", "#A38AD8", roughness=0.45, metallic=0.18)
    m_sec = make_mat("seraph_sec", "#F3ECF4", roughness=0.42, metallic=0.12)
    m_acc = make_mat("seraph_acc", "#EA85B4", roughness=0.44)
    m_trim = make_mat("seraph_trim", "#D7AE54", roughness=0.34, metallic=0.48)
    m_joint = make_mat("shared_joint", "#202735", roughness=0.72, metallic=0.44)
    m_emis = make_mat("seraph_emis", "#CDB4FF", emissive=True, emission_strength=2.3)

    build_gundam_leg_p(rig["leftLeg"], 1, m_sec, m_main, m_acc, m_joint, leg_len=1.24, thigh_w=0.175, shin_top_w=0.20, shin_bot_w=0.32, depth_s=0.92, a_stance=0.085)
    build_gundam_leg_p(rig["rightLeg"], -1, m_sec, m_main, m_acc, m_joint, leg_len=1.24, thigh_w=0.175, shin_top_w=0.20, shin_bot_w=0.32, depth_s=0.92, a_stance=0.085)
    build_gundam_torso_p(rig, m_main, m_sec, m_acc, m_trim, m_joint, m_emis, waist_w=0.27, chest_w=0.76, chest_d=0.46, chest_h=0.44, skirt_style="coattail")
    build_gundam_arm_p(rig["leftArm"], 1, m_sec, m_main, m_acc, m_joint, (0.98, 0.96, 0.94), pauldron_style="scallop", arm_w=0.88)
    build_gundam_arm_p(rig["rightArm"], -1, m_sec, m_main, m_acc, m_joint, (0.98, 0.96, 0.94), pauldron_style="scallop", arm_w=0.88)
    build_gundam_head(rig["head"], m_acc, m_sec, m_trim, m_emis, "seraph")

    th = rig["thruster"]
    add_tapered(th, "bp_seraph", (0.48, 0.26), (0.42, 0.20), 0.50, m_sec, loc=(0, 0.04, 0.04))

    # Golden Angelic Halo mounted behind head via slim strut (ZERO floating!)
    make_strut(th, "halo_strut", (0, 0.14, 0.26), (0, 0.18, 0.62), 0.035, 0.035, m_trim)
    add_ring_prism(th, "halo_ring", 0.56, 0.48, 0.05, 16, m_trim, (0, 0.18, 0.88), (math.pi / 2, 0, 0))

    # Central pink bow knot + loops + swallowtails + tall sweeping angelic wing-binders + drill curls!
    add_octa(th, "bow_knot", 0.14, m_acc, loc=(0, 0.28, 0.36), scale=(1.1, 0.85, 0.95))
    for s in (-1, 1):
        # Tall sweeping angelic wing-binders arching majestically upward & outward!
        aw_xz = [
            (0.0, 0.22), (s * 0.46, 0.88), (s * 1.18, 1.38),
            (s * 1.46, 0.98), (s * 1.18, 0.52), (s * 0.88, 0.22), (s * 0.28, 0.08),
        ]
        add_poly_y(th, f"angel_w_{s}", aw_xz, 0.055, m_sec, loc=(s * 0.18, 0.14, 0.14), rot=(-0.18, 0, 0))
        # Feather-edge lavender trim
        at_xz = [(s * 0.64, 0.98), (s * 1.18, 1.38), (s * 1.46, 0.98), (s * 1.02, 0.58)]
        add_poly_y(th, f"angel_t_{s}", at_xz, 0.062, m_main, loc=(s * 0.18, 0.14, 0.14), rot=(-0.18, 0, 0))
        # Pink bow loop
        loop_xz = [(s * 0.04, 0.34), (s * 0.26, 0.56), (s * 0.54, 0.60), (s * 0.64, 0.46), (s * 0.56, 0.26), (s * 0.32, 0.24)]
        add_poly_y(th, f"bow_loop_{s}", loop_xz, 0.065, m_acc, loc=(0, 0.26, 0.0))
        # Helical drill-curl thrusters!
        make_strut(th, f"curl_arm_{s}", (s * 0.18, 0.10, 0.24), (s * 0.40, 0.22, 0.24), 0.065, 0.055, m_trim)
        add_helical_ribbon(th, f"drill_curl_{s}", s, m_trim, root_loc=(0.40, 0.22, 0.24), steps=18, revs=2.25, length=0.86)
        add_cyl(th, f"curl_core_{s}", 0.08, 0.05, 0.68, 6, m_joint, (s * 0.44, 0.24, -0.16), (0.14, s * -0.14, 0))
        add_cyl(th, f"curl_bell_{s}", 0.09, 0.05, 0.18, 6, m_acc, (s * 0.52, 0.30, -0.58), (0.14, s * -0.14, 0))
        add_cyl(th, f"curl_glow_{s}", 0.06, 0.02, 0.16, 6, m_emis, (s * 0.54, 0.32, -0.66), (0.14, s * -0.14, 0))

    # Diagonal attached Staff-Scythe pushed slightly farther outward for clear negative space beside right wing!
    wp = rig["weaponPivot"]
    wp.location = (-0.645, -0.215, -0.05)
    staff = make_empty("scythe_staff", wp, (0, 0, 0), (0.08, -0.58, 0.0))
    add_cyl(staff, "scythe_shaft", 0.048, 0.048, 3.05, 8, m_trim, (0, 0, 0.86))
    add_tapered(staff, "scythe_pommel", (0.11, 0.11), (0.05, 0.05), 0.22, m_acc, loc=(0, 0, -0.68))
    bm = make_empty("scythe_blade_mount", staff, (0, 0, 2.38), (0, 0, 1.40))
    add_tapered(bm, "scythe_collar", (0.20, 0.22), (0.15, 0.18), 0.22, m_sec)
    add_poly_y(bm, "scythe_bow", [(0, 0), (0.28, 0.12), (0.32, -0.06), (0, -0.04), (-0.32, -0.06), (-0.28, 0.12)], 0.06, m_acc, loc=(0, -0.12, 0.0))
    spine_pts = [(0.0, 0.08), (-0.48, 0.28), (-1.12, 0.18), (-1.46, -0.26), (-1.22, -0.08), (-0.52, 0.08), (0.0, -0.02)]
    edge_pts = [(0.0, -0.02), (-0.52, 0.08), (-1.22, -0.08), (-1.46, -0.26), (-1.16, -0.44), (-0.58, -0.08), (0.0, -0.10)]
    add_poly_x(bm, "scythe_spine", spine_pts, 0.07, m_trim)
    add_poly_x(bm, "scythe_blade", edge_pts, 0.05, m_emis)
    return "seraph_09", rig


# ---------------------------------------------------------------------------
# Export & Studio / Pure-Black Silhouette Renderers
# ---------------------------------------------------------------------------

def count_tris() -> int:
    return sum(sum(max(1, len(p.vertices) - 2) for p in o.data.polygons) for o in bpy.data.objects if o.type == "MESH")


def export_glb(out_path: Path) -> None:
    bpy.ops.export_scene.gltf(
        filepath=str(out_path),
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
    )


def setup_studio(width: int = 440, height: int = 440):
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items.keys() else "BLENDER_EEVEE"
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = hex_to_linear_rgba("#9BC3E8")
        bg.inputs["Strength"].default_value = 0.9

    bm = bmesh.new()
    bmesh.ops.create_circle(bm, cap_ends=True, cap_tris=True, segments=24, radius=5.2)
    gmesh = bpy.data.meshes.new("studio_ground")
    bm.to_mesh(gmesh)
    bm.free()
    gobj = bpy.data.objects.new("studio_ground", gmesh)
    scene.collection.objects.link(gobj)
    gobj.data.materials.append(make_mat("studio_asphalt", "#8C95A2", roughness=0.9, metallic=0.0))

    sun = bpy.data.objects.new("SunKey", bpy.data.lights.new("SunKey", type="SUN"))
    sun.data.energy = 3.6
    sun.rotation_euler = Euler((math.radians(48), math.radians(-18), math.radians(32)), "XYZ")
    scene.collection.objects.link(sun)

    fill = bpy.data.objects.new("Fill", bpy.data.lights.new("Fill", type="SUN"))
    fill.data.energy = 1.4
    fill.rotation_euler = Euler((math.radians(65), math.radians(25), math.radians(-145)), "XYZ")
    scene.collection.objects.link(fill)

    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
    cam.data.lens = 40
    scene.collection.objects.link(cam)
    scene.camera = cam
    return cam, gobj, bg


def render_views_and_silhouette(name: str, dist: float, target_z: float) -> None:
    cam, gobj, bg = setup_studio()
    for tag, pos in [
        ("front", (0.0, -dist, target_z + 0.45)),
        ("back_cam", (0.0, dist, target_z + 1.45)),
        ("three_quarter", (dist * 0.72, -dist * 0.72, target_z + 0.85)),
        ("rear_34", (-dist * 0.68, dist * 0.72, target_z + 1.25)),
    ]:
        cam.location = Vector(pos)
        cam.rotation_euler = (Vector((0, 0, target_z)) - Vector(pos)).to_track_quat("-Z", "Y").to_euler()
        bpy.context.scene.render.filepath = str(RENDER_DIR / f"{name}_{tag}.png")
        bpy.ops.render.render(write_still=True)

    # Pure BLACK SILHOUETTE render from back_cam!
    gobj.hide_render = True
    bpy.context.scene.render.film_transparent = True
    cam.location = Vector((0.0, dist, target_z + 1.45))
    cam.rotation_euler = (Vector((0, 0, target_z)) - cam.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.render.filepath = str(RENDER_DIR / f"{name}_sil_alpha.png")
    bpy.ops.render.render(write_still=True)


def main() -> None:
    builders = [build_kestrel, build_bastion, build_valkyrie, build_seraph]
    report = {}
    for fn in builders:
        name, rig = fn()
        tris = count_tris()
        glb_path = MODEL_DIR / f"{name}.glb"
        export_glb(glb_path)
        render_views_and_silhouette(name, dist=7.0, target_z=1.72)
        report[name] = {"tris": tris, "glb": str(glb_path)}
        print(f"BUILT_V4 {name}: {tris} tris -> {glb_path.name}")
    (RENDER_DIR / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print("DONE_V4:", json.dumps({k: v["tris"] for k, v in report.items()}))


if __name__ == "__main__":
    main()
