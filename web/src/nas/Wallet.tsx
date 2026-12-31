import { SmartPick, type PickContext } from './Pick';
import { CalendarOutlined, CreditCardOutlined, WalletOutlined, RightOutlined } from '../skins/icons';
import { useState } from 'react';
import { Link } from 'react-router';
import { Alert, Button, Flex, Form, Input, InputNumber, Modal, Popconfirm, Select, Spin, Switch, Tag } from 'antd';
import { api } from '../api/client';
import { useResource } from '../lib/useResource';
import { useDataChanged } from '../lib/dataChanged';
import { RewardConditions } from './RewardConditions';
import { RewardTarget, type RewardProgress } from './RewardTarget';
import './wallet.css';

type Service = {
  key: string;
  name: string;
  active: boolean;
  manual: boolean;
  remaining: number;
  limit: number;
  start: string;
  end: string;
  choices: { label: string; cost: number }[];
  history: { label: string; date: string; token: string; reserved: boolean; units: number; people: number }[];
};
type Suggestion = {
  source: string;
  rule: { name: string; unit: string; cycle?: string; scope: string; rate?: number; cap?: number; per?: number };
  preview?: RewardProgress;
};
type Card = {
  id: number;
  label: string;
  title: string;
  url?: string;
  code?: string;
  clauses?: string[];
  suggestions?: Suggestion[];
  guide?: string;
  fee?: string;
  message?: string;
  status: string;
  points?: number;
  upGold?: number;
  needs: string[];
  p: Record<string, unknown>;
  sources?: Record<string, string>;
  conflicts?: string[];
  canShare?: boolean;
  services: Service[];
  references: { title: string; entry: string }[];
  assets: Record<string, { name: string; balance: number; expires?: string }>;
  rules: Record<string, { name: string; rate: number; per?: number; cap: number; unit: string; starts: string; ends?: string }>;
};
export type Line = RewardProgress & {
  trialIds?: number[];
  key: string;
  ids: number[];
  delta: number;
  detail: string;
  date?: string;
  url?: string;
  worth?: number;
  warn: number;
};
type Data = { cards: Card[]; lines: Line[]; date: string; channels: string[] };
const actions = {
  personal: '核对奖励条件',
  quota: '添加服务权益',
  asset: '登记资产',
  extra: '添加奖励规则',
  use: '登记使用或预约',
};
type Edit = { action: keyof typeof actions; c: Card; q?: Service; key?: string; suggestion?: Suggestion };
const missingFields = ({ rule }: Suggestion) =>
  [!rule.cycle && '周期', !rule.rate && '奖励比例', !rule.cap && '奖励上限'].filter(Boolean).join('、');
const options = (values: string[]) => values.map((value) => ({ value, label: value }));
const fmt = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const uuid = () =>
  crypto.randomUUID?.() ??
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (x) => {
    const n = crypto.getRandomValues(new Uint8Array(1))[0] % 16;
    return (x === 'x' ? n : (n % 4) + 8).toString(16);
  });
const field = (name: string, label: string, child: React.ReactNode, required = true) => (
  <Form.Item name={name} label={label} rules={[{ required, message: '请填写' + label }]}>
    {child}
  </Form.Item>
);
const num = (min = 0, precision = 2, max = 100000000) => (
  <InputNumber style={{ width: '100%' }} min={min} precision={precision} max={max} />
);
const day = <Input type="date" />;
const toggle = (name: string, label: string) => (
  <Form.Item name={name} label={label} valuePropName="checked">
    <Switch />
  </Form.Item>
);
function Rows({ quota }: { quota: boolean }) {
  return (
    <Form.List name={quota ? 'choices' : 'tiers'}>
      {(fields, { add, remove }) => (
        <>
          {fields.map((f) => (
            <div key={f.key} className="wl-pair">
              <Form.Item
                name={[f.name, quota ? 'label' : 'from']}
                label={quota ? '服务名称' : '超过金额（元）'}
                rules={[{ required: true }]}
              >
                {quota ? <Input maxLength={28} /> : num(0.01)}
              </Form.Item>
              <Form.Item
                name={[f.name, quota ? 'cost' : 'rate']}
                label={quota ? '每人扣减' : '超出部分每元奖励'}
                rules={[{ required: true }]}
              >
                {num(quota ? 1 : 0.000001, quota ? 0 : 6, 10000)}
              </Form.Item>
              {(!quota || fields.length > 1) && (
                <Button size="small" onClick={() => remove(f.name)}>
                  移除此行
                </Button>
              )}
            </div>
          ))}
          {fields.length < (quota ? 8 : 6) && (
            <Button onClick={() => add()}>{quota ? '添加共享项目' : '添加分段倍率'}</Button>
          )}
        </>
      )}
    </Form.List>
  );
}
function Editor({
  edit,
  data,
  busy,
  error,
  save,
  close,
}: {
  edit: Edit;
  data: Data;
  busy: boolean;
  error: string;
  save: (id: number, body: object) => void;
  close: () => void;
}) {
  const { action, c, q, key } = edit;
  const [token] = useState(uuid);
  const initial =
    action === 'personal'
      ? c.p
      : action === 'use'
        ? { date: data.date, people: 1, choice: 0, reserved: false }
        : action === 'quota'
          ? { cycle: 'year', start: data.date, choices: [{ cost: 1 }] }
          : action === 'asset'
            ? key
              ? c.assets[key]
              : {}
            : key
              ? c.rules[key]
              : edit.suggestion?.rule ?? { unit: '积分', rate: 1, cycle: 'month', scope: 'card', starts: data.date.slice(0, 7) + '-01' };
  return (
    <Modal open centered={action === 'personal'} title={action === 'personal' ? actions[action] : actions[action] + ' · ' + c.label}
      footer={null} onCancel={close} maskClosable={false}>
      <Form
        className={action === 'personal' ? 'wl-personal' : undefined}
        layout="vertical"
        initialValues={initial}
        onFinish={(values) => {
          const value = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== ''));
          save(c.id, q ? { action, key: q.key, token, ...value } : { action, key: key ?? token, value });
        }}
      >
        {action === 'personal' ? (
          <div className="wl-personal-fields">
            <div className="wl-holder-card">{c.label}</div>
            <RewardConditions card={c} today={data.date} />
            {c.code === 'czb-ces' &&
              field('milesChannel', '已核实的里程渠道', <Select allowClear options={options(data.channels)} />, false)}
            {(c.code === 'czb-tourism' || c.label.includes('红利')) &&
              toggle('installment', '本月已满足分期加额条件（次月重置）')}
            <details className="wl-optional">
              <summary>提醒设置</summary>
              {toggle('alert', 'Bark 提醒封顶及到期（共享规则按首卡）')}
              {field('warn', '接近上限提醒（%）', num(1, 0, 100))}
            </details>
          </div>
        ) : action === 'use' ? (
          <>
            {field(
              'choice',
              '服务',
              <Select options={q?.choices.map((v, i) => ({ label: v.label + ' · 每人扣 ' + v.cost, value: i }))} />,
            )}
            {field('people', '人数或份数', num(1, 0, 10000))}
            {field('date', '使用日期', day)}
            {toggle('reserved', '仅预留额度（请另行向银行预约）')}
          </>
        ) : (
          <>
            {edit.suggestion && <Alert type="info" title={edit.suggestion.source}
              description={(missingFields(edit.suggestion) ? '请补充' + missingFields(edit.suggestion) + '。' : '') +
                '请核对累计范围、渠道和生效日。生效日暂按所选周期起始日填写，保存后参与推荐和提醒。'} />}
            {field('name', '名称', <Input maxLength={32} />)}
            {action === 'asset' ? (
              <>
                {field('balance', '余额（同一到期日一笔）', num())}
                {field('expires', '到期日', day, false)}
              </>
            ) : action === 'quota' ? (
              <>
                {field('limit', '共享总额度', num(1, 0, 100000))}
                {field(
                  'cycle',
                  '重置周期',
                  <Select
                    options={[
                      { value: 'year', label: '自然年' },
                      { value: 'anniversary', label: '生效周年' },
                      { value: 'month', label: '自然月' },
                      { value: 'once', label: '有效期内不重置' },
                    ]}
                  />,
                )}
                {field('start', '生效日', day)}
                {field('end', '到期日', day, false)}
                <Rows quota />
              </>
            ) : (
              <>
                {field(
                  'scope',
                  '累计范围',
                  <Select
                    options={[
                      { value: 'card', label: '仅此卡' },
                      { value: 'owner', label: '同一持卡人本行全部卡（只需配置一次）' },
                    ]}
                  />,
                )}
                {field(
                  'channels',
                  '支付渠道（留空含全部）',
                  <Select mode="multiple" options={options(data.channels)} />,
                  false,
                )}
                <div className="wl-pair">
                  {field(
                    'cycle',
                    '周期',
                    <Select
                      options={[
                        { value: 'month', label: '自然月' },
                        { value: 'year', label: '自然年' },
                      ]}
                    />,
                  )}
                  {field('unit', '奖励单位', <Select options={options(['积分', '元', '里程', 'UP金', '次'])} />)}
                  {field('per', '每消费多少元（默认 1）', num(1), false)}
                  {field('rate', '对应奖励（1% 填 0.01）', num(0.000001, 6, 10000))}
                  {field('cap', '每期奖励上限', num(0.01))}
                  {field('minimum', '最低消费总额', num(), false)}
                  {field('count', '至少几笔', num(0, 0, 10000), false)}
                  {field('starts', '生效日', day)}
                  {field('ends', '截止日', day, false)}
                </div>
                {field('value', '每千单位估值（元，可选）', num(), false)}
                <Rows quota={false} />
              </>
            )}
          </>
        )}
        {error && <Alert type="error" title={error} />}
        <Button type="primary" htmlType="submit" block style={{ marginTop: 16 }} loading={busy}>
          {action === 'personal' ? '一键确认并启用' : '保存'}
        </Button>
      </Form>
    </Modal>
  );
}

const states: Record<string, string> = {
  ready: '官网已同步',
  pending: '待同步',
  needs_review: '官网待核对',
  needs_product: '缺卡种',
  not_found: '官网未匹配',
  ambiguous: '多个版本',
  unavailable: '官网暂不可用',
};
export function Wallet({
  mode,
  cardId,
  month,
  expanded,
  current = true,
  onCard,
  context,
}: {
  context?: PickContext;
  expanded?: boolean;
  current?: boolean;
  onCard?: (id: number) => void;
  mode: 'rules' | 'rights' | 'advice' | 'progress';
  cardId?: number;
  month?: string;
}) {
  const [edit, set] = useState<Edit>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const [term, search] = useState('');
  const [showAll, expand] = useState(false);
  const [plan, trial] = useState('');
  const [trialForm] = Form.useForm();
  const url = '/api/offers/portfolio?' + (month ? 'month=' + month : '');
  const quote = useResource<Data>(plan ? url + plan + (cardId ? '&selected=' + cardId : '') : null);

  const rules = mode === 'rules',
    rights = mode === 'rights',
    advice = mode === 'advice';
  const { data, refresh, error: loadError } = useResource<Data>(url);
  useDataChanged(() => Promise.all([refresh(), quote.refresh()]));
  async function save(id: number, body: object) {
    if (busy) return;
    wait(true);
    fail('');
    try {
      await api.put('/api/offers/portfolio/' + id, body);
      set(undefined);
      await refresh();
    } catch (e) {
      fail(e instanceof Error ? e.message : '保存失败，请核对参数');
    } finally {
      wait(false);
    }
  }
  const head = rules ? '持卡奖励条件' : rights ? '服务权益与到期日' : advice ? '下一笔用哪张卡' : '奖励进度与积分资产';
  if (data && !data.cards) return null;
  if (!data?.cards)
    return loadError ? (
      <Alert
        type="warning"
        title={head + '暂时无法读取'}
        action={<Button onClick={() => void refresh()}>重试</Button>}
      />
    ) : (
      <Spin />
    );
  if (!data.cards.length || !Array.isArray(data.lines)) return null;
  const { cards, channels } = data;
  const lines = plan ? (quote.data?.lines ?? []) : data.lines;
  const requested = cardId;
  const id = rules ? (cards.find((c) => c.id === requested)?.id ?? cards[0].id) : cardId;
  const filtered = cards.filter(
    (c) =>
      (!id || c.id === id) &&
      (!term ||
        [
          c.label,
          c.title,
          c.guide,
          ...c.references.map((r) => r.title),
          ...c.services.map((q) => q.name),
          ...Object.values(c.assets).map((a) => a.name),
        ]
          .join(' ')
          .toLowerCase()
          .includes(term.toLowerCase())),
  );
  const all = lines.filter((l) => (!id || l.ids.includes(id)) && !(advice && l.reference));
  const drafts = rules || mode === 'progress'
    ? filtered.flatMap(c => (c.suggestions ?? []).map(s => ({ c, s }))) : [];
  const worth = (l: Line) => (l.unit === '元' ? l.delta : l.worth != null ? (l.delta * l.worth) / 1000 : undefined);
  const ranked = [...all].sort((a, b) =>
    plan
      ? Number(b.delta > 0) - Number(a.delta > 0) || (worth(b) ?? -1) - (worth(a) ?? -1)
      : (rules ? Number(!!b.reference) - Number(!!a.reference) : 0) ||
        Number(!a.reference && a.earned >= a.cap) - Number(!b.reference && b.earned >= b.cap) ||
        Number(a.unknown) - Number(b.unknown),
  );
  const remove = (c: Card, kind: string, key: string) => (
    <Popconfirm title="确定移除这项记录？" onConfirm={() => save(c.id, { action: 'remove', kind, key })}>
      <Button size="small" type="text" danger>
        移除
      </Button>
    </Popconfirm>
  );
  const diary = filtered
    .flatMap((c) =>
      [
        ...c.services.flatMap((s) => [
          ...s.history.filter((h) => h.reserved).map((h) => ({ date: h.date, text: h.label + ' · 已预留' })),
          ...(s.active && s.remaining && s.end !== '9999-12-31'
            ? [{ date: s.end, text: s.name + ' · 余 ' + s.remaining + ' 到期' }]
            : []),
        ]),
        ...Object.values(c.assets).flatMap((a) =>
          a.expires && a.balance ? [{ date: a.expires, text: a.name + ' · ' + a.balance + ' 到期' }] : [],
        ),
        ...lines.filter((l) => l.date && l.ids[0] === c.id).map((l) => ({ date: l.date!, text: l.name + ' · 见规则' })),
      ].map((e) => ({ ...e, label: c.label })),
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const Icon = rights ? CalendarOutlined : advice ? CreditCardOutlined : WalletOutlined;
  const preview = advice && !plan && !showAll && ranked.length > 2;
  const body = (
    <>
      {error && !edit && <Alert title={error} type="error" closable />}
      {rules && (
        <Select
          aria-label="选择奖励卡片"
          style={{ width: '100%' }}
          showSearch
          optionFilterProp="label"
          value={id}
          onChange={onCard}
          options={cards.map((c) => ({ value: c.id, label: c.label + ' · ' + (states[c.status] ?? '待核对') }))}
        />
      )}
      {rights && (
        <Input.Search
          allowClear
          placeholder="搜索卡片、机场、高铁、体检等"
          onChange={(e) => search(e.target.value.trim())}
        />
      )}
      {advice && (
        <Form
          form={trialForm}
          layout="inline"
          onValuesChange={() => trial('')}
          initialValues={{ channel: '微信' }}
          onFinish={(v) => trial('&plan=' + v.amount + '&channel=' + encodeURIComponent(v.channel))}
        >
          <Form.Item name="channel">
            <Select aria-label="支付渠道" style={{ width: 120 }} options={options(channels)} />
          </Form.Item>
          <Form.Item name="amount" rules={[{ required: true, message: '填写消费金额' }]}>
            <InputNumber
              aria-label="消费金额"
              min={0.01}
              max={10000000}
              precision={2}
              placeholder="金额（元）"
              style={{ width: 136 }}
            />
          </Form.Item>
          <Button htmlType="submit" type="primary">
            试算
          </Button>
          {plan && (
            <Button
              onClick={() => {
                trialForm.resetFields();
                trial('');
              }}
            >
              清除
            </Button>
          )}
        </Form>
      )}
      {advice && <div className="trial-presets" role="group" aria-label="快捷试算">
        {[100, 500, 1000, 5000].map(amount => <button key={amount} type="button" aria-label={'试算 ' + amount + ' 元'}
          onClick={() => { trialForm.setFieldsValue({ amount }); trialForm.submit(); }}>¥{amount}</button>)}
      </div>}
      {advice && current && plan && context && quote.data && !quote.loading && !quote.error && <SmartPick cards={filtered} lines={all} context={context} plan={plan} />}
      {!rules && diary.length > 0 && (
        <details>
          <summary>权益日历 · {diary.length} 项</summary>
          {diary.map((d, i) => (
            <div key={i}>
              {d.date}　{d.text} · {d.label}
            </div>
          ))}
        </details>
      )}
      {!rights && (
        <>
          <small>
            {plan
              ? '按单项预计增量展示，已估值项目优先。不同单位不直接比较，奖励不可直接相加。'
              : '按人民币交易估算，不计入实省。'}{' '}
            未出账、商户排除和资格请对照银行。
          </small>
          <div className="wl-grid wl-rewards">
            {drafts.map(({ c, s }) => (
              <article key={c.id + ':' + s.rule.name}>
                {!rules && <small>{c.label}</small>}
                <b>{s.rule.name} <Tag color="blue">官网参考 · 待核对</Tag></b>
                <small>{s.source}</small>
                {s.preview ? <RewardTarget line={s.preview} rules={rules} current={false} />
                  : <strong>{missingFields(s) ? '待补充' + missingFields(s) : '请核对奖励条件'}</strong>}
                <small>{s.rule.scope === 'owner' ? '同一持卡人本行合计' : '仅此卡'} · 确认前不推荐、不提醒</small>
                <Flex wrap align="center" gap={12}>
                  {rules ? <Button onClick={() => set({ action: 'extra', c, suggestion: s })}>
                    {s.preview ? '核对并启用' : '补全规则'}
                  </Button> : <Link to={'/cards?tab=points&cardId=' + c.id}>前往核对</Link>}
                  {c.url && <a target="_blank" rel="noreferrer" href={c.url}>查看官网</a>}
                </Flex>
              </article>
            ))}
            {(preview ? ranked.slice(0, 2) : ranked).map((l) => (
              <article key={l.key} data-done={!l.reference && !l.unknown && l.earned >= l.cap}>
                {!rules && <small>
                  {cards
                    .filter((c) => (plan && l.trialIds ? l.trialIds : l.ids).includes(c.id))
                    .map((c) => c.label)
                    .join('、')}
                </small>}
                <b>{l.name}</b>
                {plan && (
                  <strong>
                    预计增加 {fmt(l.delta)} {l.unit} {l.unit !== '元' && worth(l) != null ? '≈ ¥' + fmt(worth(l)!) : ''}
                  </strong>
                )}
                <RewardTarget line={l} rules={rules} current={current} />
                <small>
                  {l.detail}
                  {l.date ? ' · ' + l.date : ''}
                </small>
                <Flex gap={12}>
                  {l.url && (
                    <a href={l.url} target="_blank" rel="noreferrer">
                      规则原文
                    </a>
                  )}
                  {rules && l.reference && l.reviewId === id && filtered[0] &&
                    <Button type="link" size="small" onClick={() => set({ c: filtered[0], action: 'personal' })}>补全个人条件</Button>}
                  {(!rules || (l.reviewId && l.reviewId !== id)) &&
                    <Link to={'/cards?tab=points&cardId=' + (l.reviewId ?? id ?? l.ids[0])}>
                      {rules ? '前往待核对卡片' : '核对条件'}
                    </Link>}
                </Flex>
              </article>
            ))}
          </div>
          {rules && !all.length && !drafts.length && <div className="wl-no-target">
            <b>尚无可计算的专属封顶金额</b>
            <small>可在下方查看渠道上限，或按银行条款添加奖励倍率和上限。保存后自动计算封顶金额和消费进度。</small>
          </div>}
          {advice && !plan && ranked.length > 2 && <Button type="text" onClick={() => expand(!showAll)}>
            {showAll ? '收起其他奖励' : '查看全部 ' + ranked.length + ' 项奖励'}
          </Button>}
          {quote.loading && <Spin />}
          {quote.error && (
            <Alert type="warning" title="试算暂时失败，请重试" action={<Button onClick={quote.refresh}>重试</Button>} />
          )}
          {!rules && !drafts.length && !quote.loading && !quote.error && !ranked.length && <small>暂无可计算规则，需补充卡种或奖励条件。</small>}
        </>
      )}
      {!advice &&
        filtered.map((c) => (
          <details className="wl-card" key={c.id} open={rules || !!id || !!term || undefined}>
            <summary>
              <span>{rules ? '权益与规则管理' : c.label}</span>
              <small>
                {states[c.status]}{c.services.some(s => s.active) && ' · ' + c.services.filter(s => s.active).length + ' 项额度'}
                {c.needs.length ? ' · 待补条件' : ''}
              </small>
            </summary>
            <div className="wl-content">
              <b>{c.title || '待识别卡种'}</b>
              {c.code === 'citic-yue' && !c.needs.length &&
                <div><Tag color="success">{c.p.limit ? '阶梯试算已启用' : '已参与同名悦卡合并试算'}</Tag></div>}
              {c.needs.map((n) => (
                <strong key={n}>{n}</strong>
              ))}
              {c.guide && <div>{c.guide}</div>}
              {c.message && <small>{c.message}</small>}
              {c.fee && <small>年费 · {c.fee}</small>}
              <Flex wrap gap={12}>
                {c.url && (
                  <a href={c.url} target="_blank" rel="noreferrer">
                    查看官网
                  </a>
                )}
                {rules ? (
                  <Link to={'/offers?tab=benefits&cardId=' + c.id}>查看权益</Link>
                ) : (
                  <Link to={'/cards?tab=points&cardId=' + c.id}>奖励条件</Link>
                )}
                <Link to={'/use?pane=savings&cardId=' + c.id}>查看实省</Link>
              </Flex>
              {!!c.clauses?.length && (
                <details>
                  <summary>官网奖励条款 · {c.clauses.length} 条</summary>
                  <small>原文摘录含限制和例外。请先核对适用版本，未建模的条款不会计入估算。</small>
                  {c.clauses.map((t) => (
                    <p key={t}>{t}</p>
                  ))}
                </details>
              )}
              {c.references.length > 0 && (
                <details>
                  <summary>产品权益参考 · {c.references.length} 项</summary>
                  {c.references.map((r) => (
                    <p key={r.title}>
                      <b>{r.title}</b>　{r.entry}
                    </p>
                  ))}
                </details>
              )}
              {rules && (
                <>
                  <Flex className="wl-actions" wrap gap={8}>
                    <Button type="primary" onClick={() => set({ c, action: 'personal' })}>
                      核对奖励条件
                    </Button>
                    <Button onClick={() => set({ c, action: 'extra' })}>添加奖励规则</Button>
                  </Flex>
                  {Object.entries(c.rules).map(([key, r]) => (
                    <div key={key}>
                      {r.name} · 每{r.per ?? 1}元 {r.rate} · 上限 {r.cap}
                      {r.unit} · {r.starts} 至 {r.ends || '长期'}
                      <Button type="link" onClick={() => set({ c, action: 'extra', key })}>
                        编辑
                      </Button>
                      {remove(c, 'extra', key)}
                    </div>
                  ))}
                </>
              )}
              <Flex className="wl-actions" wrap gap={8}>
                <Button onClick={() => set({ c, action: 'asset' })}>登记资产</Button>
                <Button onClick={() => set({ c, action: 'quota' })}>添加服务权益</Button>
              </Flex>
              {(c.points != null || c.upGold != null) && (
                <small>
                  卡片资料 · 积分 {c.points ?? '未填'} · UP 金 {c.upGold ?? '未填'}
                </small>
              )}
              {Object.entries(c.assets).map(([key, a]) => (
                <div key={key}>
                  {a.name} · {fmt(a.balance)} {a.expires && a.expires + ' 到期'}
                  <Button type="link" onClick={() => set({ c, action: 'asset', key })}>
                    修改
                  </Button>
                  {remove(c, 'asset', key)}
                </div>
              ))}
              <div className="wl-grid">
                {c.services.map((q) => (
                  <article key={q.key}>
                    <b>
                      {q.name} · {q.active ? '余 ' + q.remaining + ' / ' + q.limit : '非有效期'}
                    </b>
                    <small>
                      {q.start} 至 {q.end === '9999-12-31' ? '长期' : q.end} ·{' '}
                      {q.manual ? '自定义' : '内置参考，资格及次数请核对银行'}
                    </small>
                    <small>{q.choices.map((v) => v.label + ' × ' + v.cost).join(' / ')}</small>
                    <Flex wrap gap={6}>
                      <Button size="small" onClick={() => set({ c, q, action: 'use' })}>
                        登记使用或预约
                      </Button>
                      {q.manual && remove(c, 'quota', q.key)}
                    </Flex>
                    {q.history.map((h) => (
                      <div key={h.token}>
                        {h.date} {h.label} · {h.reserved ? '预留' : '已用'} {h.units}
                        {h.reserved && h.date <= data.date && (
                          <Button
                            size="small"
                            onClick={() => save(c.id, { action: 'confirm', key: q.key, token: h.token })}
                          >
                            确认使用
                          </Button>
                        )}
                        <Popconfirm
                          title="撤销并恢复额度？"
                          onConfirm={() => save(c.id, { action: 'undo', key: q.key, token: h.token })}
                        >
                          <Button type="link">撤销</Button>
                        </Popconfirm>
                      </div>
                    ))}
                  </article>
                ))}
              </div>
            </div>
          </details>
        ))}
      {rights && !filtered.length && <small>没有匹配的卡片或权益</small>}
      {edit && (
        <Editor
          edit={edit}
          data={data}
          error={error}
          busy={busy}
          save={save}
          close={() => {
            set(undefined);
            fail('');
          }}
        />
      )}
    </>
  );
  return (
    <section className="wl-box" data-mode={mode}>
      {rules ? (
        <>
          <div className="wl-title"><Icon/><b>{head}</b></div>
          {body}
        </>
      ) : (
        <details open={advice || expanded || !!id || undefined}>
          <summary className="wl-title">
            <Icon/><b>{head}</b><small>{rights ? filtered.length + ' 张卡' : all.length + drafts.length + ' 项'}</small><RightOutlined/>
          </summary>
          <div className="wl-content">{body}</div>
        </details>
      )}
    </section>
  );
}
