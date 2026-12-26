import { useEffect, useRef, useState } from 'react';
import { Button, Modal } from 'antd';
import type { Draft } from './ledger';

// 只在打开核对窗口时读取当前设备上的文件。关闭后立刻释放链接。
function Original({ file, region, label, close }: {
  file: File; region: Draft['region']; label: string; close: () => void;
}) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const area = region && region.top >= 0 && region.bottom <= 1 && region.bottom > region.top ? region : undefined;
  useEffect(() => {
    const local = URL.createObjectURL(file);
    setUrl(local);
    return () => URL.revokeObjectURL(local);
  }, [file]);
  function locate() {
    const el = viewport.current;
    if (!el || !area) return;
    el.scrollTop = Math.max(0, el.scrollHeight * area.top -
      Math.max(12, (el.clientHeight - el.scrollHeight * (area.bottom - area.top)) / 2));
  }
  return <Modal open title={label + ' · 原图'} width={640} onCancel={close}
    footer={<Button type="primary" onClick={close}>返回核对</Button>}>
    {failed ? '无法预览，请对照相册中的原图核对。' : <div ref={viewport} className="return-source">
      {url && <div>
        <img alt={label} src={url} onLoad={locate} onError={() => setFailed(true)} />
        {area && <div aria-hidden style={{ top: area.top * 100 + '%', height: (area.bottom - area.top) * 100 + '%' }} />}
      </div>}
    </div>}
  </Modal>;
}

export function DraftSource({ row }: { row: Draft }) {
  const [open, setOpen] = useState(false);
  const label = row.screenshot ? '第 ' + row.screenshot + ' 张' + (row.position ? ' · 第 ' + row.position + ' 笔' : '') : '流水第 ' + row.position + ' 笔';
  return <>
    <strong>{label}</strong>
    {row.original && <Button type="link" size="small" onClick={() => setOpen(true)}>查看原图</Button>}
    {open && row.original && <Original label={label} file={row.original} region={row.region} close={() => setOpen(false)} />}
  </>;
}
