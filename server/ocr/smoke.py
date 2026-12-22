"""Run in the final image, offline, as the application user."""
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

image = np.full((180, 360, 3), 255, np.uint8)
for y, text in [(65, "125.00"), (145, "-2.50")]:
    cv2.putText(image, text, (45, y), cv2.FONT_HERSHEY_SIMPLEX, 1.6, (0, 0, 0), 3, cv2.LINE_AA)
result = subprocess.run(
    [sys.executable, "-I", str(Path(__file__).with_name("recognize.py"))],
    input=cv2.imencode(".png", image)[1].tobytes(), stdout=subprocess.PIPE, check=True, timeout=60,
)
if result.stdout.decode().split() != ["125.00", "-2.50"]:
    raise SystemExit(f"OCR smoke test failed: {result.stdout!r}")

# Exercise tile seams, repeated amounts, negative signs and the JSON worker protocol.

strip = np.full((2400, 576, 3), 255, np.uint8)
labels = ["9327.21", "4.00", "-2.50", "9900.00", "59.00", "59.00", "11880.00"]
for y, label in zip([80, 526, 675, 1040, 1550, 1650, 2310], labels):
    cv2.putText(strip, label, (150, y), cv2.FONT_HERSHEY_SIMPLEX, 1.6, (0, 0, 0), 3, cv2.LINE_AA)
check = subprocess.run(
    [sys.executable, "-I", str(Path(__file__).with_name("recognize.py")), "--long-bill", "--review"],
    input=cv2.imencode(".png", strip)[1].tobytes(), stdout=subprocess.PIPE, check=True, timeout=60,
)
observed = json.loads(check.stdout)["text"].split()
if observed != labels:
    raise SystemExit(f"Long screenshot regression: {observed!r}")
