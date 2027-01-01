import { limit } from './vault.js';
export class LoginRequired extends Error {
}
const sameHost=location.pathname.startsWith('/kaxu/');
let connection;
export function active(){
    return sameHost||Boolean(connection&&connection.until>Date.now());
}
export function end(){
    const last=connection;
    connection=undefined;
    if(last)fetch(last.root+'/kaxu-sync/disconnect',{method:'POST',headers:{Authorization:'Bearer '+last.access},
        credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',keepalive:true}).catch(()=>{});
}
export async function pair(root,code){
    if(sameHost||!/^https:\/\//.test(root)||new URL(root).origin!==root||!/^[a-zA-Z0-9_-]{43}$/.test(code))
        throw Error('请填写 NAS 的 HTTPS 网址和完整的一次性连接码');
    let response;
    try{
        response=await fetch(root+'/kaxu-sync/connect',{method:'POST',credentials:'omit',cache:'no-store',
            redirect:'error',headers:{Authorization:'Bearer '+code},referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20000)});
    }catch{throw Error('连接失败，请核对 NAS 版本、连接码、HTTPS 证书和网络。也可以从 NAS 的 /kaxu/ 入口登录。')}
    if(!response.ok)throw Error('连接码已失效或 NAS 版本不支持，请重新生成');
    const data=await response.json();
    if(!/^[a-zA-Z0-9_-]{43}$/.test(data.access)||!Number.isFinite(data.until))throw Error('NAS 返回的连接无效');
    end();
    connection={root,access:data.access,until:data.until};
}
export async function issue(site){
    if(!sameHost)throw Error('请在 NAS 操作');
    return JSON.parse(await request('/phone-code',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({site})}));
}

async function request(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(), 30000);
    try {
        if(!active())throw new LoginRequired('连接已结束，请重新连接 NAS');
        const response = await fetch((sameHost?'/api/local':connection.root+'/kaxu-sync') + path, {
            ...options,
            credentials: sameHost?'same-origin':'omit',
            referrerPolicy: 'no-referrer',
            headers: sameHost?options.headers:{...options.headers,Authorization:'Bearer '+connection.access},
            cache: 'no-store',
            redirect: 'error',
            signal: controller.signal
        });
        if (response.status === 401) {
            connection=undefined;
            throw new LoginRequired(sameHost?'请先在此设备登录 NAS，再重试。':'会话已结束，请重新连接 NAS');
        }
        const result = await response.text();
        if (!response.ok) {
            const error = JSON.parse(result).error;
            throw new Error(error || 'NAS 请求失败');
        }
        return result;
    } catch (error) {
        if (error instanceof TypeError || error instanceof DOMException || error instanceof SyntaxError) {
            throw new Error('无法确认 NAS 响应，请检查网络后重试。本机记录已保留。');
        }
        throw error;
    } finally{
        clearTimeout(timer);
    }
}
export const pull = async ()=>JSON.parse(await request(''));
export async function push(book) {
    if (!book.nas) throw new Error('请先读取 NAS 数据');
    if (!book.pending.length) throw new Error('同一张卡关联的本机账单过多，请先拆分这批记录');
    if ((book.nas.mobileVersion ?? 1) < 2 && book.pending.some((c)=>c.kind === 'bill' || c.kind === 'card')) {
        throw new Error('请升级 NAS 并刷新副本后，再提交本机卡片和账单');
    }
    const changes = book.pending.map((item)=>item.kind === 'paid' ? {
            uid: item.uid,
            kind: item.kind,
            target: item.target
        } : item.kind === 'bill' ? {
            uid: item.uid,
            kind: item.kind,
            target: item.target,
            data: item.data
        } : item);
    const result = JSON.parse(await request('/sync', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            account: book.nas.account,
            changes
        })
    }));
    if (result.account !== book.nas.account || result.applied + result.skipped !== changes.length) {
        throw new Error('未能核对同步结果，本机记录已保留。');
    }
    return result;
}
export const backups = async ()=>JSON.parse(await request('/backups'));
export const readBackup = (id)=>request('/backups/' + encodeURIComponent(id));
export const deleteBackup = (id)=>request('/backups/' + encodeURIComponent(id), {
        method: 'DELETE'
    });
export async function uploadBackup(raw) {
    if (raw.length > limit) throw new Error('超过 NAS 单份 8 MiB 上限，请导出到文件');
    await request('/backups', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/octet-stream'
        },
        body: raw
    });
}
export function download(raw) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([
        raw
    ], {
        type: 'application/json'
    }));
    a.download = '卡序-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href), 60000);
}
