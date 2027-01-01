export const empty = ()=>({
        changed: new Date().toISOString(),
        nas: null,
        pending: []
    });
export const today = ()=>new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Shanghai'
    }).format(new Date());
export const currency = (value, unit = 'CNY')=>(unit === 'CNY' ? '¥' : unit + ' ') + (value / 100).toLocaleString('zh-CN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
export const stamp = (value)=>new Date(value).toLocaleString('zh-CN', {
        hour12: false
    });
export function cents(text) {
    const value = Math.round(Number(text) * 100);
    if (!/^\d+(\.\d{1,2})?$/.test(text) || value <= 0 || value > 2_147_483_647) throw new Error('请输入正数金额，最多两位小数');
    return value;
}
export const ref = ({ id, version })=>({
        id,
        version
    });
export function describe(item) {
    if (item.kind === 'card') return '新卡 · ' + item.data.bankName + ' ' + item.data.cardLast4;
    if (item.kind === 'bill') return '账单 · ' + item.label + ' ' + item.period;
    return item.kind === 'paid' ? '结清 · ' + item.label + ' ' + item.period : (item.kind === 'plan' ? '消费 · ' : '到账 · ') + item.data.description;
}
const text = (v)=>typeof v === 'string';
const hash = (s)=>typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const id = (n)=>typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const uid = (v)=>typeof v === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const validRef = (r)=>id(r.id) && hash(r.version);
const date = (s)=>text(s) && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s).toISOString().startsWith(s);
const entry = (r)=>date(r.date) && text(r.description) && text(r.destination) && id(r.amount);
const purchase = (r)=>entry(r) && text(r.source) && date(r.due) && id(r.expected);
const nullable = (n)=>n === null || Number.isSafeInteger(n);
function validChange(c) {
    if (!uid(c.uid)) return false;
    if (c.kind === 'card') return text(c.data.bankName) && /^\d{4}$/.test(c.data.cardLast4) && [
        c.data.statementDay,
        c.data.dueDay
    ].every((n)=>id(n) && n <= 31);
    if (c.kind === 'bill') return text(c.label) && text(c.period) && date(c.data.date) && date(c.data.due) && id(c.data.amount) && typeof c.data.paid === 'boolean' && (typeof c.target === 'string' ? uid(c.target) : validRef(c.target));
    if (c.kind === 'plan') return purchase(c.data);
    if (c.kind === 'paid') return validRef(c.target) && text(c.label) && text(c.period) && id(c.amount) && text(c.currency);
    return c.kind === 'receipt' && entry(c.data) && (c.target === undefined || (typeof c.target === 'string' ? uid(c.target) : validRef(c.target)));
}
export function validSnapshot(s) {
    return hash(s.account) && text(s.time) && Number.isFinite(Date.parse(s.time)) && s.destinations.every(text) && s.cards.every((c)=>id(c.id) && text(c.name) && text(c.status) && id(c.statementDay)) && s.bills.every((b)=>validRef(b) && text(b.name) && text(b.period) && text(b.currency) && date(b.due) && nullable(b.left) && nullable(b.amount) && typeof b.paid === 'boolean') && s.plans.every((p)=>validRef(p) && purchase(p) && Number.isSafeInteger(p.left) && typeof p.closed === 'boolean') && s.receipts.every((r)=>id(r.id) && entry(r));
}
export function validate(book) {
    if (!text(book.changed) || !Number.isFinite(Date.parse(book.changed)) || !Array.isArray(book.pending) || !book.pending.every(validChange) || new Set(book.pending.map((c)=>c.uid)).size !== book.pending.length || !(book.nas === null || validSnapshot(book.nas))) throw new Error('本机账本格式不正确');
    return book;
}
export function mergeSnapshot(book, nas) {
    if (!validSnapshot(nas)) throw new Error('NAS 返回的数据版本不兼容');
    if (book.nas && book.nas.account !== nas.account) throw new Error('当前 NAS 或账号与本机记录不一致，已停止同步');
    return {
        ...book,
        nas
    };
}
export function conflicts(change, nas) {
    if (change.kind === 'plan' || change.kind === 'card') return false;
    const target = change.target;
    if (!target || typeof target === 'string') return false;
    const rows = change.kind === 'paid' ? nas?.bills : change.kind === 'bill' ? nas?.cards : nas?.plans;
    return !rows?.some((r)=>r.id === target.id && r.version === target.version);
}
export function nextBatch(pending) {
    if (pending.length <= 100) return pending;
    const links = new Map();
    for (const c of pending)if ((c.kind === 'receipt' || c.kind === 'bill') && typeof c.target === 'string') {
        links.set(c.target, [
            ...links.get(c.target) ?? [],
            c.uid
        ]);
    }
    const picked = new Set();
    for (const c of pending){
        if (picked.has(c.uid)) continue;
        const related = links.get(c.uid) ?? [];
        if (picked.size + related.length + 1 > 100) break;
        picked.add(c.uid);
        for (const item of related)picked.add(item);
    }
    return pending.filter((c)=>picked.has(c.uid));
}
