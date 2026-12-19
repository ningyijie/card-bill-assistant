"""Read one upright PNG/JPEG from stdin. No network, on-disk input or persistent worker."""
import os
import sys
from pathlib import Path

os.environ["OPENCV_IO_MAX_IMAGE_PIXELS"] = "24000000"
os.environ["OPENBLAS_NUM_THREADS"] = "1"
import cv2
import numpy as np
import onnxruntime as ort

cv2.setNumThreads(1)
MODELS = Path(__file__).resolve().parent
MAX_BOXES = 800


def session(name):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    return ort.InferenceSession(str(MODELS / (name + ".onnx")), options, providers=["CPUExecutionProvider"])


def infer(model, pixels):
    tensor = pixels.transpose(2, 0, 1)[None]
    return model.run(None, {model.get_inputs()[0].name: tensor})[0][0]


def decode(rec, alphabet, crop):
    height, width = crop.shape[:2]
    target = min(960, max(8, int(48 * width / height)))
    x = cv2.resize(crop, (target, 48), interpolation=cv2.INTER_CUBIC).astype("float32") / 127.5 - 1
    probabilities = infer(rec, np.pad(x, ((0, 0), (0, max(0, 64 - target)), (0, 0))))
    # CTC blank is 0. Separate equal digits separated by a blank, e.g. 9,900.00.
    ids = probabilities.argmax(1)
    keep = (ids != 0) & (ids != np.r_[-1, ids[:-1]])
    if not keep.any() or probabilities.max(1)[keep].mean() < 0.50:
        return ""
    return "".join(alphabet[i] for i in ids[keep]).strip()


def detect(det, image):
    x = image.astype("float32") / 255
    x -= (.485, .456, .406)
    x /= (.229, .224, .225)
    scores = infer(det, x)[0]
    contours = cv2.findContours((scores > .30).astype("uint8"), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    for contour in contours:
        left, top, width, height = cv2.boundingRect(contour)
        if width < 3 or height < 4 or scores[top:top+height, left:left+width].max() < .50:
            continue
        yield left, top, width, height


def read_lines(boxes):
    # Amounts and dates on the right can be offset by half a line for wrapped names.
    row = []
    for center, left, width, height, text in sorted(boxes):
        if row and (center - baseline > .84 * max(first_height, height)
                    or any(min(left + width, x + w) - max(left, x) > min(width, w) * .3 for x, w, _ in row)):
            yield " ".join(item[2] for item in sorted(row))
            row = []
        if not row:
            baseline, first_height = center, height
        row.append((left, width, text))
    if row:
        yield " ".join(item[2] for item in sorted(row))


def recognize(data, compact=False, plans=False, bill_width=960):
    image = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("invalid image")
    h, w = image.shape[:2]
    # Limit detector memory independently of the height of scroll screenshots.
    # A second, smaller pass can keep right-aligned amounts and tails on their own rows.
    # Bound detector work on long bank statements without changing the uploaded file.
    scale = min(1.75, bill_width / w, 9600 / h)
    # Shared long screenshots can be only a few pixels per digit. Enlarge the
    # narrow preview for expense capture only, within the existing tile budget.
    if plans and w < 384 and h >= 3 * w:
        scale = min(8, 768 / w, 9600 / h)
    if compact:
        scale = min(scale * .86, 576 / w)
    width, height = [max(32, round(n * scale / 32) * 32) for n in (w, h)]
    image = cv2.resize(image, (width, height), interpolation=cv2.INTER_CUBIC)
    det, rec = session("det"), session("rec")
    alphabet = [""] + rec.get_modelmeta().custom_metadata_map["character"].splitlines() + [" "]
    if len(alphabet) != rec.get_outputs()[0].shape[-1]:
        raise ValueError("inconsistent OCR alphabet")
    # Use an overlap at both ends. Only the tile owning the center emits each box.
    step = min(1024, (320_000 // width // 32) * 32)
    boxes = []
    count = 0
    for start in range(0, height, step):
        offset = max(0, start - 96)
        tile = image[offset:start + step + 96]
        for x, y, a, b in detect(det, tile):
            y += offset
            center = y + b // 2
            if not start <= center < start + step:
                continue
            count += 1
            if count > MAX_BOXES:
                raise ValueError("too many regions")
            pad = round(.65 * a * b / (a + b))
            crop = image[max(0, y-pad):y+b+pad, max(0, x-pad):x+a+pad]
            text = decode(rec, alphabet, crop)
            if text and text not in ("<", ">", "›"):
                boxes.append((center, x, a, b, text))
    return "\n".join(read_lines(boxes))


if __name__ == "__main__":
    bill_width = 576 if "--long-bill" in sys.argv else 448 if "--small-bill" in sys.argv else 960
    print(recognize(sys.stdin.buffer.read(), compact="--compact" in sys.argv,
                    plans="--plans" in sys.argv, bill_width=bill_width))
