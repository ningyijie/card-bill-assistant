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


def decode_scored(rec, alphabet, crop, *, amount=False):
    height, width = crop.shape[:2]
    target = min(960, max(8, int(48 * width / height)))
    x = cv2.resize(crop, (target, 48), interpolation=cv2.INTER_CUBIC).astype("float32") / 127.5 - 1
    probabilities = infer(rec, np.pad(x, ((0, 0), (0, max(0, 64 - target)), (0, 0))))
    # CTC blank is 0. Separate equal digits separated by a blank, e.g. 9,900.00.
    ids = probabilities.argmax(1)
    keep = (ids != 0) & (ids != np.r_[-1, ids[:-1]])
    scores = probabilities.max(1)[keep]
    score = float(scores.mean()) if scores.size else 0.
    if score < .50:
        return "", score
    chars = [alphabet[i] for i in ids[keep]]
    if amount:
        # Both reads have to agree on currency. Evaluate the weakest digit,
        # sign or decimal separately from spacing and the currency glyph.
        score = min((float(s) for ch, s in zip(chars, scores) if ch not in " ￥¥"), default=0.)
    return "".join(chars).strip(), score


def decode(rec, alphabet, crop):
    return decode_scored(rec, alphabet, crop)[0]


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


def amount_bounds(ink):
    ys, xs = np.where(ink)
    if len(ys) < 8:
        return
    top, bottom, left, right = ys.min(), ys.max()+1, xs.min(), xs.max()+1
    # A cut-off sign, leading digit or decimal is not safe to infer.
    if not top or not left or bottom == ink.shape[0] or right == ink.shape[1]:
        return
    if bottom-top < 6 or right-left < bottom-top:
        return
    return top, bottom, left, right


def read_amount(patch, rec, alphabet, label, *, observations=None):
    """Validate a monetary field twice, including its sign and currency."""
    # A lone zero often has no detection box. Locate red ink on the ORIGINAL
    # row, even if the label and the price were combined into one text box.
    ink = patch[:, :, 2].astype("int16") - patch[:, :, 0] > 45
    bounds = amount_bounds(ink if ink.any() else patch.max(axis=2) < 145)
    if not bounds:
        return
    top, bottom, left, right = bounds
    values = []
    reads = [(1, "color"), (3, "blue")]
    if label == "单价":
        # Grayscale prices on compressed screenshots can lose a digit's
        # confidence in the blue channel. Still require two agreeing reads.
        reads.append((2, "color"))
    # Currency + one digit is sensitive to a few pixels of margin.
    if label in ("待付款", "运费") and right-left < 4*(bottom-top):
        reads.extend([(0, "blue"), (0, "contrast"), (6, "blue"), (6, "color")])
        # A wide gap between the sign, currency and digit can make ￥ look
        # like a separate * or ×. Retry the whole freight field at a tighter
        # aspect ratio without stripping any leading sign or trailing digits.
        if (label == "运费" and right-left > 2.5 * (bottom-top)
                and np.any(np.diff(np.flatnonzero(ink.any(axis=0))) > .35 * (bottom-top))):
            reads.extend([(0, "compact"), (2, "compact")])
    for pad, channel in reads:
        crop = patch[max(0, top-pad):bottom+pad, max(0, left-pad):right+pad]
        if channel in ("blue", "compact"):
            crop = cv2.cvtColor(crop[:, :, 0], cv2.COLOR_GRAY2BGR)
            if channel == "compact":
                crop = cv2.resize(crop, None, fx=.5, fy=1, interpolation=cv2.INTER_AREA)
        elif channel == "contrast":
            crop = 255 - cv2.convertScaleAbs(255 - crop, alpha=2.3)
        text, score = decode_scored(rec, alphabet, crop, amount=True)
        # List views often render the label and price in the same colour.
        # Never remove another label, a unit price, or an extra digit.
        value = text.replace(" ", "").removeprefix(label).lstrip(":：")
        if observations is not None:
            observations.append(value)
        if score < .80 or not re.fullmatch(r"[+\-−]?[￥¥](?:[0-9]{1,8}|[0-9]{1,3}(?:,[0-9]{3}){1,2})(?:\.[0-9]{1,2})?", value):
            continue
        if values and values[0][0] != value:
            return
        values.append((value, score))
        if len(values) == 2:
            return value, min(values[0][1], score)


def merge_payment_labels(layout, h, w):
    """Join only adjacent fragments of an order's payment label on one line."""
    joined, removed = {}, set()
    for i, first in enumerate(layout):
        if not re.fullmatch(r"(?:共\d+件商品)?实", first["text"].replace(" ", "")):
            continue
        cy = first["y"] + first["h"]/2
        # The detector's box covers the core of a glyph. Compare the gap in
        # pixels with the text height, not with the height of the screenshot.
        right = (j for j, box in enumerate(layout) if box["x"] > first["x"]
                 and abs(box["y"] + box["h"]/2 - cy) <= first["h"]*.6)
        j = min(right, key=lambda index: layout[index]["x"], default=None)
        if j is None:
            continue
        second = layout[j]
        gap = (second["x"] - first["x"] - first["w"])*w
        size = max(first["h"], second["h"])
        if (j in removed or not re.match(r"^付(?:款|金额)(?:[:：￥¥]|$)", second["text"].replace(" ", ""))
                or min(first["score"], second["score"]) < .8 or min(first["h"], second["h"]) < .6*size
                or abs(second["y"] + second["h"]/2 - cy) > .45*size
                or not -.1*size*h <= gap <= 3.25*size*h):
            continue
        top = min(first["y"], second["y"])
        joined[i] = {"text": first["text"] + second["text"], "score": min(first["score"], second["score"]),
                     "x": first["x"], "w": round(second["x"] + second["w"] - first["x"], 6),
                     "y": top, "h": round(max(first["y"]+first["h"], second["y"]+second["h"]) - top, 6)}
        removed.add(j)
    return [joined.get(i, b) for i, b in enumerate(layout) if i not in removed]


def amount_review(layout, source, rec, alphabet, damaged=None):
    """Read only rows anchored by an order label. Never rewrite first-pass text."""
    h, w = source.shape[:2]
    anchors = re.compile(r"^(?:共\d+件商品)?(商品总额|总金额|总额|运费|待付款|实付(?:款|金额)?)(?![\u4e00-\u9fff])")
    remaining = 40
    for box in layout:
        match = anchors.match(box["text"].replace(" ", ""))
        if not match:
            continue
        center = box["y"] + box["h"]/2
        y = round(h * center)
        pad = min(240, max(round(.03 * w), round(1.25 * h * box["h"])))
        left = round(w * .55)
        if pad < 4 or w-left > 2000:
            continue
        patch = source[max(0, y-pad):y+pad+1, left:]
        observed = [] if damaged is not None and match[1].startswith("实付") else None
        result = read_amount(patch, rec, alphabet, match[1], observations=observed)
        if result:
            label = "实付款" if match[1].startswith("实付") else match[1]
            yield {"label": label, "value": result[0], "y": round(center, 6), "score": round(result[1], 4)}
        elif observed:
            # Reuse the same original payment crop and all readings, including
            # weak ones. Do not run a second page pass or consult another row.
            damaged[center] = (patch, observed)
        remaining -= 1
        if not remaining:
            break


def payment_prefix(rec, alphabet, summary, patch, observed):
    """An obscured decimal can corroborate the integer part, never a payment."""
    # Reject signs, multiple amounts, conflicting digits and readable decimals,
    # even when the original local reads failed the confidence threshold.
    suffix = r"\.(?!.*[万亿负减])[a-zA-Z\u4e00-\u9fff↑⬆⇧]{0,2}"
    fragment = re.fullmatch(r"(?:共1件商品)?实付(?:款|金额)?[:：]?[￥¥]([1-9][0-9]{0,7})" + suffix, summary)
    if not fragment or any(s and not re.fullmatch(r"[￥¥]?" + fragment[1] + suffix, s) for s in observed):
        return
    # A translucent gray floating button obscures color and brightness. Retain
    # only the red contrast, without reconstructing any missing pixels.
    red = patch[:, :, 2].astype("int16") - patch[:, :, 0]
    ink = red > 45
    bounds = amount_bounds(ink)
    if not bounds:
        return
    top, bottom, left, right = bounds
    if abs(top + bottom - len(patch)) > bottom-top or not ink[top:bottom].any(axis=1).all():
        return
    score = 1.
    for pad, factor in ((1, 2), (3, 3)):
        area = red[max(0, top-pad):bottom+pad, max(0, left-pad):right+pad]
        crop = cv2.cvtColor(255 - np.clip(factor*area, 0, 255).astype("uint8"), cv2.COLOR_GRAY2BGR)
        value, confidence = decode_scored(rec, alphabet, crop, amount=True)
        if confidence < .85 or not re.fullmatch(r"[￥¥]" + fragment[1] + r"\.", value.replace(" ", "")):
            return
        score = min(score, confidence)
    return "￥" + fragment[1], score


def order_unit_review(layout, source, rec, alphabet, presale, damaged=None):
    """Read the separate unit-price field only when a list total is damaged."""
    h, w = source.shape[:2]
    pad = round(.033*w)
    if not 4 <= pad <= 240:
        return

    def center(box):
        return box["y"] + box["h"] / 2

    headers = [i for i, box in enumerate(layout) if re.search(r"订单(?:编号|号)", box["text"].replace(" ", ""))]
    if not headers or len(headers) > 40 or (not presale and len(headers) < 2):
        return
    # A missing unit box can be located from the repeated layout only when
    # the order headers have regular spacing. Do not bridge a missing header.
    step = None
    if len(headers) >= 3:
        gaps = np.diff([center(layout[i]) * h for i in headers])
        spacing = float(np.median(gaps))
        if .36*w <= spacing <= .7*w and np.max(abs(gaps-spacing)) <= .12*spacing:
            step = spacing

    remaining = 8
    for start, end in zip(headers, headers[1:] + [len(layout)]):
        block = layout[start+1:end]
        anchors = [b for b in block if "实付" in b["text"].replace(" ", "")]
        if len(anchors) != 1:
            continue
        anchor = anchors[0]
        paid = center(anchor)
        # Labels, currency and digits can be separate boxes on the same row.
        row = sorted((b for b in block if abs(center(b)-paid) <= max(anchor["h"], b["h"])*.84),
                     key=lambda b: b["x"])
        summary = "".join(b["text"] for b in row).replace(" ", "")
        if (re.search(r"实付(?:款|金额)?[:：]?(?:[￥¥]|人民币|CNY)?\d+(?:,\d{3})*(?:\.\d{1,2})?元?[↑⬆⇧]?$", summary)
                or re.search(r"共(?!1件)\d+件", summary)):
            continue
        above = [b for b in block if center(b) < paid - anchor["h"]]
        quantities = [b for b in above if re.search(r"[×xX*]\s*\d+", b["text"])]
        if quantities:
            if len(quantities) != 1 or not re.search(r"[×xX*]\s*1$", quantities[0]["text"]):
                continue
        elif "共1件商品" not in summary:
            continue
        prices = [b for b in above if b["x"] >= .25 and re.fullmatch(r"[￥¥][\d.,]+", b["text"].replace(" ", ""))]
        if len(prices) > 1:
            continue
        if prices:
            box = prices[0]
            if quantities and abs(center(quantities[0])-center(box))*h > pad:
                continue
            y = round(center(box)*h)
            left, right = max(.255, box["x"]-.04), min(1., box["x"]+box["w"]+.04)
        elif quantities and quantities[0]["x"] > .7 and re.fullmatch(r"[×xX*]\s*1", quantities[0]["text"]):
            # Price column between the voucher thumbnail and quantity.
            y = round(center(quantities[0])*h)
            left, right = .26, .54
        elif step and not quantities:
            y = round(paid*h - .18*step)
            left, right = .26, .54
        else:
            continue
        if y-pad <= center(layout[start])*h or y+pad >= anchor["y"]*h:
            continue
        if damaged and paid in damaged:
            prefix = payment_prefix(rec, alphabet, summary, *damaged[paid])
            if prefix:
                yield {"label": "实付整数部分", "value": prefix[0], "y": round(paid, 6), "score": round(prefix[1], 4)}
        # read_amount requires two agreeing reads with a currency symbol.
        # Keep this evidence separate from the payment, even if they agree.
        result = read_amount(source[y-pad:y+pad+1, round(w*left):round(w*right)], rec, alphabet, "单价")
        if result and result[0].startswith(("￥", "¥")):
            yield {"label": "单价", "value": result[0], "y": round(y/h, 6), "score": round(result[1], 4)}
        remaining -= 1
        if not remaining:
            break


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


def order_bands(source, rec, alphabet, header_count):
    """Tiny order lists: locate repeated red totals and compare with the item column."""
    h, w = source.shape[:2]
    right = source[:, round(w * .64):]
    red = right[:, :, 2].astype('int16') - right[:, :, 0] > 30
    ys = np.flatnonzero(red.sum(1) >= max(2, round(w * .015)))
    if not len(ys):
        return [], []
    centers = [round(g.mean()) for g in np.split(ys, np.flatnonzero(np.diff(ys) > 2)+1)]
    if not 3 <= len(centers) <= 40 or header_count >= len(centers):
        return [], []
    gaps = np.diff(centers)
    step = np.median(gaps)
    if not .36*w <= step <= .7*w or np.max(abs(gaps-step)) > step*.12:
        return [], []
    # Red totals are near the bottom of each card. Keep one region per card
    # even if its number is unreadable, so manual review cannot shift rows.
    edges = [max(0., centers[0] - .82*step)]
    edges.extend(min(h, y + .18*step) for y in centers)
    regions = [{"top": round(float(a)/h, 6), "bottom": round(float(b)/h, 6)}
               for a, b in zip(edges, edges[1:])]

    def price(y, left, right, pad, channel=None):
        patch = source[max(0,y-pad):y+pad+1, round(w*left):round(w*right)]
        if not patch.size:
            return None
        if channel is not None:
            patch = cv2.cvtColor(patch[:, :, channel], cv2.COLOR_GRAY2BGR)
        zoom = min(6, 960/patch.shape[1])
        crop = cv2.resize(patch, None, fx=zoom, fy=zoom, interpolation=cv2.INTER_CUBIC)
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
        elif len(consistent) == 1 and unit - {None} == set(consistent):
            # Resolve a tie only if the item column AND two wider readings
            # agree. It still stays a candidate, never the paid amount.
            wider = [price(y, .76, .96, size) for size in (pad, larger)]
            result.append(consistent[0] if wider == consistent * 2 else None)
        else:
            result.append(None)
    return result, regions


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
    layout = []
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
            text, score = decode_scored(rec, alphabet, crop)
            # Detect on bounded tiles, recover small unreadable regions from original pixels.
            if not text and scale < .85 and count <= 400:
                x0, x1 = max(0, x-pad), x+a+pad
                y0, y1 = max(0, y-pad), y+b+pad
                original = source[y0*h//height:(y1*h+height-1)//height,
                                  x0*w//width:(x1*w+width-1)//width]
                if original.size:
                    text, score = decode_scored(rec, alphabet, original)
            if text and text not in ("<", ">", "›"):
                boxes.append((center, x, a, b, text))
                if review:
                    layout.append({"x": round(x/width, 6), "y": round(y/height, 6),
                                   "w": round(a/width, 6), "h": round(b/height, 6),
                                   "text": text, "score": round(score, 4)})
    text = "\n".join(read_lines(boxes))
    if not review:
        return text
    layout.sort(key=lambda box: (box["y"] + box["h"]/2, box["x"]))
    header = "\n".join(text.splitlines()[:6])
    period = re.search(r"20\d{2}[-./年](1[0-2]|0?[1-9])", header)
    presale = "预售订单" in header.replace(" ", "")
    compact_text = text.replace(" ", "") if plans else ""
    count = len(re.findall(r"订单(?:编号|号)", compact_text))
    order_list = plans and (presale or count >= 2) and not re.search(r"订单(?:详情|信息)", compact_text)
    damaged = {} if order_list else None
    if order_list:
        layout = merge_payment_labels(layout, h, w)
    output = {"text": text, "boxes": layout,
              "amounts": list(amount_review(layout, source, rec, alphabet, damaged))}
    if order_list:
        output["amounts"].extend(order_unit_review(layout, source, rec, alphabet, presale, damaged))
    if plans and h >= 3*w and presale:
        output["bands"], output["bandRegions"] = order_bands(source, rec, alphabet, count)
    elif not plans and period and "中信" in header and h >= 3*w:
        output["dates"] = date_review(boxes, image, rec, alphabet, int(period[1]))
    return json.dumps(output, ensure_ascii=False)


if __name__ == "__main__":
    bill_width = 576 if "--long-bill" in sys.argv else 448 if "--small-bill" in sys.argv else 960
    print(recognize(sys.stdin.buffer.read(), compact="--compact" in sys.argv,
                    plans="--plans" in sys.argv, bill_width=bill_width, review="--review" in sys.argv))
