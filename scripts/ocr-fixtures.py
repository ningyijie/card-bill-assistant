"""Render fictitious Chinese OCR examples with Pillow. No screenshots or account data as inputs.

To intentionally refresh the checked-in fixtures, run
    python3 scripts/ocr-fixtures.py /path/to/a/Chinese/font.ttc
CI consumes the same PNGs on every run and needs no fonts or Pillow.
"""
from pathlib import Path
import sys

from PIL import Image, ImageDraw, ImageFont

out = Path(__file__).with_name("ocr-fixtures")
out.mkdir(exist_ok=True)
red = "#d82732"


def render(name, rows, width=640, *, back_to_top=False, voucher_price=None):
    scale = width / 640
    height = 80 * len(rows) + 32
    image = Image.new("RGB", (width, round(height * scale)), "white")
    draw = ImageDraw.Draw(image)
    for index, row in enumerate(rows):
        center = index * 80 + 56
        font = ImageFont.truetype(sys.argv[1], round((30 if index == 0 else 26) * scale))
        for i, label in enumerate(row[:2]):
            color = red if i and len(row) == 3 else "#24282e"
            draw.text((round((608 if i else 32) * scale), round(center * scale)), label,
                      font=font, fill=color, anchor="rm" if i else "lm")
        if voucher_price and index == len(rows) - 2:
            # A separate thumbnail, price and right-aligned quantity in the last order.
            draw.rectangle((24, center-34, 167, center+34), fill="#fff0e2")
            draw.text((96, center-16), "可叠加官方优惠使用", font=ImageFont.truetype(sys.argv[1], 14),
                      fill="#24282e", anchor="mm")
            draw.text((96, center+13), "1000", font=font, fill="#24282e", anchor="mm")
            draw.text((190, center), voucher_price, font=font, fill="#24282e", anchor="lm")
        draw.line((24, round((center + 40) * scale), width - 24, round((center + 40) * scale)), "#e8ecf0")
    if back_to_top:
        # Draw over real text. The last digit remains partly visible to a
        # close-up read, but the arrow can be mistaken for a character.
        overlay = ImageDraw.Draw(image, "RGBA")
        x, y = width - 26, image.height - 51
        overlay.ellipse((x-23, y-23, x+23, y+23), fill=(65, 65, 65, 150))
        overlay.line([(x, y+10), (x, y-8)], "white", width=2)
        overlay.line([(x-8, y), (x, y-8), (x+8, y)], "white", width=2)
        overlay.line([(x-8, y-12), (x+8, y-12)], "white", width=2)
    image.quantize(128).save(out / (name + ".png"), optimize=True)


pending = [
    ("订单详情",), ("编号：DEMO-20250516-147", "待出库", red), ("测试礼品券600元", "￥456.78"),
    ("商品总额", "￥456.78", red), ("运费", "+￥0", red), ("总金额：", "￥456.78", red),
    ("待付款：", "￥0", red), ("下单时间：", "2025-05-16 12:26:45"),
]
render("shipping", pending)
render("shipping-small", pending, 408)
render("shipping-spaced", pending[:4] + [("运费", "+ ￥ 0", red)] + pending[5:], 896)
render("unpaid", pending[:6] + [("待付款：", "￥456.78", red)] + pending[7:])

for name, status, paid in [
    ("completed", "已完成", "￥329.50"), ("refunded", "已退款", "￥329.50"),
    ("conflict", "已完成", "￥32.95"),
]:
    render(name, [
        ("订单详情",), (status, "订单号：2025051700123456"), ("示例酒店代金券", "￥500.00"),
        ("订单信息",), ("订单编号：", "2025051700123456"), ("商品总额：", "￥329.50"),
        ("下单时间：", "2025-05-17 13:25"), ("支付方式：", "支付宝"), ("实付款：", paid, red),
    ])

render("statement", [
    ("未出账单",), ("交易笔数：3笔",),
    ("财付通-示例超市", "-2.50", red), ("2025-05-18", "尾号1111"),
    ("财付通-示例超市", "14.00"), ("2025-05-18", "尾号1111"),
    ("支付宝-示例商户", "1,250.00"), ("2025-05-17", "尾号2222"),
])
render("receipts", [
    ("账户明细", "储蓄卡尾号6666"), ("2025-05-20",), ("转账收入", "+329.50"),
    ("消费支出", "-56.00"), ("账户余额", "1999.00"), ("2025-05-19",), ("跨行转入", "+456.78"),
])

render("pending", pending[:4] + [("运费", "+￥0.00", red)] + pending[5:])
render("missing", pending[:4] + [("运费", "+￥0.00", red), pending[5], ("待付款：",)] + pending[7:])
render("list", [
    ("预售订单",), ("已完成", "订单编号：2025051900004512"), ("测试商品一", "￥126.50"),
    ("共1件商品", "实付款：￥126.50", red),
    ("已退款", "订单编号：2025051900004513"), ("测试商品二", "￥321.00"),
    ("共1件商品", "实付款：￥321.00", red),
    ("已完成", "订单编号：2025051900004514"), ("测试商品三", "￥126.50"),
    ("共1件商品", "实付款：￥126.50", red),
])

# Eighteen same-day orders. A floating control has obscured the final paid
# amount; the unit price is a suggestion only and cannot enter the total.
long_orders = [("预售订单",)]
for index in range(18):
    long_orders.extend([
        ("已完成", f"订单编号：202505190001{index+10:04d}"),
        ("测试商品", "￥11880.0 ×1" if index == 17 else "￥126.50 ×1"),
        ("共1件商品", "实付款：" if index == 17 else "实付款：￥126.50", red),
    ])
render("long-orders", long_orders)

# The same five orders with and without a floating back-to-top button.
short_orders = [("预售订单",)]
for index, price in enumerate(["126.50", "329.50", "126.50", "640.0", "9900"]):
    paid = price if "." in price else price + ".0"
    day = "20250519" if index < 4 else "20250518"
    short_orders.extend([
        ("已完成", f"订单编号：{day}0002{index+10:04d}"),
        ("测试商品", f"￥{price} ×1"),
        ("共1件商品 实付款：", f"￥{paid}", red),
    ])
render("orders-clear", short_orders)
render("orders-button", short_orders, back_to_top=True)

# Two alternate item rows for the same obscured order. A marketing slogan
# in the thumbnail is separate from the price, and the summary still says
# one item even when the narrow quantity digit looks like a capital I.
for variant, item in [
    ("promo", ("可叠加平台优惠使用", "￥9900.0 ×1")),
    ("quantity", ("测试商品", "￥9900 ×I")),
]:
    render("orders-button-" + variant, short_orders[:-2] + [item, short_orders[-1]], back_to_top=True)
render("orders-button-voucher", short_orders[:-2] + [("", "×1"), short_orders[-1]],
       back_to_top=True, voucher_price="￥9900.0")
