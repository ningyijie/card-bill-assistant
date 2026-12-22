"""Read one upright PNG/JPEG from stdin. No network, on-disk input or persistent worker."""
import json
import re
from collections import Counter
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


def date_review(boxes, image, rec, alphabet, month):
    """Read only damaged date prefixes. A second crop must corroborate each date."""
    allowed = {month, (month - 2) % 12 + 1}
    def valid(text):
        m = re.match(r"^(\d{2})[-./](\d{2})", text)
        if m and int(m[1]) in allowed and 1 <= int(m[2]) <= 31:
            return m[1] + "-" + m[2]

    revised = boxes.copy()
    remaining = 24
    for i, (y, x, w, h, text) in enumerate(boxes):
        if not remaining:
            break
        if x > image.shape[1] * .25 or valid(text) or not re.match(r"^\d{1,2}[-./]\d{2}", text):
            continue
        remaining -= 1
        votes = Counter()
        for height, width in ((.15, 3.7), (.15, 4.1), (.15, 5.1), (.28, 3.7), (.28, 5.1)):
            pad = max(1, round(h * height))
            left = max(0, x - round(h * .43))
            patch = image[max(0, y-h//2-pad):y+(h+1)//2+pad, left:x+min(w, round(h*width))]
            contrast = 255 - cv2.convertScaleAbs(255 - patch, alpha=2.3)
            candidate = valid(decode(rec, alphabet, contrast))
            if candidate:
                votes[candidate] += 1
        if votes and max(votes.values()) >= (2 if len(votes) == 1 else 3):
            revised[i] = (y, x, w, h, votes.most_common(1)[0][0])
    return "\n".join(read_lines(revised))


def order_bands(source, rec, alphabet):
    """Tiny order lists: locate repeated red totals and compare with the item column."""
    h, w = source.shape[:2]
    right = source[:, round(w * .64):]
    red = right[:, :, 2].astype('int16') - right[:, :, 0] > 30
    ys = np.flatnonzero(red.sum(1) >= max(2, round(w * .015)))
    if not len(ys):
        return []
    centers = [round(g.mean()) for g in np.split(ys, np.flatnonzero(np.diff(ys) > 2)+1)]
    if not 3 <= len(centers) <= 40:
        return []
    gaps = np.diff(centers)
    step = np.median(gaps)
    if not .36*w <= step <= .7*w or np.max(abs(gaps-step)) > step*.12:
        return []

    def price(y, left, right, pad, channel=None):
        patch = source[max(0,y-pad):y+pad+1, round(w*left):round(w*right)]
        if not patch.size:
            return None
        if channel is not None:
            patch = cv2.cvtColor(patch[:, :, channel], cv2.COLOR_GRAY2BGR)
        crop = cv2.resize(patch, None, fx=6, fy=6, interpolation=cv2.INTER_CUBIC)
        label = decode(rec, alphabet, crop).replace(" ", "")
        match = re.fullmatch(r"[￥¥YV]?([1-9]\d{0,6}\.\d{1,2})", label)
        return float(match[1]) if match else None

    result = []
    for y in centers:
        # Red text on white: compare two crop sizes and two colour channels.
        pad = round(step*.045)
        larger = round(step*.06)
        votes = Counter(price(y, .77, .94, size, channel) for size, channel in
                        [(pad, None), (larger, None), (pad, 0), (pad, 1)])
        votes.pop(None, None)
        unit = {price(y-round(step*.18), .27, .455, size) for size in (pad, larger)}
        # Currency symbols may look like an extra leading digit. Require an
        # independent match before using either reading of that disagreement.
        if len(votes) > 1:
            for v in list(votes):
                if v not in unit and any(alt in unit and str(v).endswith(str(alt)) for alt in votes):
                    del votes[v]
        # A suggestion is never a payment. Ignore conflicting strong readings.
        consistent = [v for v, n in votes.items() if n >= 3 or (v in unit and n >= 2)]
        if len(consistent) == 1 and (len(votes) == 1 or votes[consistent[0]] >= 3):
            result.append(consistent[0])
        elif len(votes) == 1 and next(iter(votes)) in unit:
            result.append(next(iter(votes)))
        else:
            result.append(None)
    return result


def recognize(data, compact=False, plans=False, bill_width=960, review=False):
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
    source = image
    image = cv2.resize(source, (width, height), interpolation=cv2.INTER_CUBIC)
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
            # Detect on bounded tiles, recover small unreadable regions from original pixels.
            if not text and scale < .85 and count <= 400:
                x0, x1 = max(0, x-pad), x+a+pad
                y0, y1 = max(0, y-pad), y+b+pad
                original = source[y0*h//height:(y1*h+height-1)//height,
                                  x0*w//width:(x1*w+width-1)//width]
                if original.size:
                    text = decode(rec, alphabet, original)
            if text and text not in ("<", ">", "›"):
                boxes.append((center, x, a, b, text))
    text = "\n".join(read_lines(boxes))
    if not review:
        return text
    output = {"text": text}
    header = "\n".join(text.splitlines()[:6])
    period = re.search(r"20\d{2}[-./年](1[0-2]|0?[1-9])", header)
    if plans and w < 384 and h >= 3*w and "预售订单" in header and "订单编号" not in text:
        output["bands"] = order_bands(source, rec, alphabet)
    elif not plans and period and "中信" in header and h >= 3*w:
        output["dates"] = date_review(boxes, image, rec, alphabet, int(period[1]))
    return json.dumps(output, ensure_ascii=False)


if __name__ == "__main__":
    bill_width = 576 if "--long-bill" in sys.argv else 448 if "--small-bill" in sys.argv else 960
    print(recognize(sys.stdin.buffer.read(), compact="--compact" in sys.argv,
                    plans="--plans" in sys.argv, bill_width=bill_width, review="--review" in sys.argv))
