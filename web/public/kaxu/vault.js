import { validate } from './model.js';
const format = 'card-local-v1';
const utf8 = new TextEncoder();
const additionalData = utf8.encode(format);
export const limit = 8 * 1024 * 1024;
function encode(bytes) {
    let s = '';
    for(let i = 0; i < bytes.length; i += 16384)s += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return btoa(s);
}
const decode = (s)=>Uint8Array.from(atob(s), (ch)=>ch.charCodeAt(0));
export async function derive(password, salt = encode(crypto.getRandomValues(new Uint8Array(16)))) {
    const base = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, [
        'deriveKey'
    ]);
    const key = await crypto.subtle.deriveKey({
        name: 'PBKDF2',
        hash: 'SHA-256',
        iterations: 600000,
        salt: decode(salt)
    }, base, {
        name: 'AES-GCM',
        length: 256
    }, false, [
        'encrypt',
        'decrypt'
    ]);
    return {
        key,
        salt
    };
}
export async function seal(book, secret) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = utf8.encode(JSON.stringify(validate(book)));
    const encrypted = await crypto.subtle.encrypt({
        name: 'AES-GCM',
        iv,
        additionalData
    }, secret.key, bytes);
    const raw = JSON.stringify({
        format,
        iv: encode(iv),
        salt: secret.salt,
        content: encode(new Uint8Array(encrypted))
    });
    return {
        book,
        secret,
        raw
    };
}
export async function unlock(raw, password) {
    try {
        const data = JSON.parse(raw);
        if (data.format !== format || data.salt.length !== 24 || data.iv.length !== 16 || decode(data.salt).length !== 16 || decode(data.iv).length !== 12) throw new Error();
        const secret = await derive(password, data.salt);
        const bytes = await crypto.subtle.decrypt({
            name: 'AES-GCM',
            iv: decode(data.iv),
            additionalData
        }, secret.key, decode(data.content));
        const book = validate(JSON.parse(new TextDecoder().decode(bytes)));
        return {
            book,
            secret,
            raw
        };
    } catch  {
        throw new Error('口令不正确，或文件已损坏、版本不兼容。本机数据未更改。');
    }
}
function storage(write) {
    return new Promise((resolve, reject)=>{
        const request = indexedDB.open('card-local-v1', 1);
        request.onupgradeneeded = ()=>request.result.createObjectStore('vault');
        request.onerror = ()=>reject(new Error('无法打开本机储存，请检查浏览器权限'));
        request.onsuccess = ()=>{
            const db = request.result;
            const tx = db.transaction('vault', write ? 'readwrite' : 'readonly');
            const store = tx.objectStore('vault');
            const current = store.get('current');
            const previous = store.get('previous');
            let stale = false;
            if (write) current.onsuccess = ()=>{
                if (current.result !== write.before) {
                    stale = true;
                    tx.abort();
                    return;
                }
                if (write.backup && write.before) store.put(write.before, 'previous');
                store.put(write.after, 'current');
            };
            tx.oncomplete = ()=>{
                db.close();
                resolve({
                    current: write?.after ?? current.result,
                    previous: write?.backup ? write.before : previous.result
                });
            };
            tx.onabort = ()=>{
                db.close();
                reject(new Error(stale ? '另一窗口已修改账本，请锁定后重新打开' : '本机写入失败，请检查剩余空间'));
            };
        };
    });
}
export const load = ()=>storage();
export const persist = (before, after, backup = false)=>storage({
        before,
        after,
        backup
    });
