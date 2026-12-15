# Runs inside Marmoset Toolbag 4 (toolbag.exe -hide <this file>), started by src/lowpoly/bake.ts.
# It imports no glTF (build 4062: "cannot determine file type"), so bake.ts hands it OBJ files.
# Reads the job from the JSON file named by SPONZA_BAKE_JOB, bakes, writes <job>.log and quits.
#
# Toolbag's tangent spaces are Custom, Marmoset, Mikk, Maya, 3D Studio Max and Unity: none is the
# per-pixel UV frame our web files use, so the normal map is baked in object space ("Normals (Object)")
# and src/bake/object-space.ts converts it.
import json
import os
import traceback

import mset

job_file = os.environ["SPONZA_BAKE_JOB"]
job = json.load(open(job_file))
log = open(job_file + ".log", "w")


def say(text):
    log.write(str(text) + "\n")
    log.flush()


try:
    mset.newScene()
    baker = mset.BakerObject()
    group = baker.addGroup("part")
    targets = {child.name.lower(): child for child in group.getChildren()}
    say("targets %s" % sorted(targets))
    high, low = targets["high"], targets["low"]
    for path, target in ((job["high"], high), (job["low"], low)):
        model = mset.importModel(path)
        model.parent = target
        say("%s in %s" % (os.path.basename(path), target.name))
    if job.get("normalMap"):
        # The detail of Intel's own normal map goes into the bake with the geometry.
        texture = mset.Texture(job["normalMap"])
        texture.sRGB = False
        material = mset.Material("high")
        material.setSubroutine("surface", "Normals")
        material.surface.setField("Normal Map", texture)
        material.surface.setField("Flip Y", job["flipGreen"])
        material.assign(high, True)
    low.minOffset = job["minOffset"]
    low.maxOffset = job["maxOffset"]
    baker.outputPath = job["output"]
    baker.outputBits = 8
    baker.outputSamples = job["samples"]
    baker.outputWidth = baker.outputHeight = job["size"]
    baker.edgePadding = "Custom"
    baker.edgePaddingSize = job["padding"]
    baker.outputSoften = 0
    baker.ignoreBackfaces = True
    baker.smoothCage = True
    baker.multipleTextureSets = False
    # Only touch maps by name: writing to every handle of getAllMaps() crashed build 4062.
    baker.getMap("Normals").enabled = False
    normals = baker.getMap("Normals (Object)")
    normals.enabled = True
    normals.dither = False
    baker.bake()
    if job.get("scene"):
        mset.saveScene(job["scene"])
    say("done")
except Exception:
    say(traceback.format_exc())
finally:
    log.close()
    mset.quit()
