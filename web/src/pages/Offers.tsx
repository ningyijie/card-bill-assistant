import { Wallet } from '../nas/Wallet';
import { useRef, useState } from 'react';
import { useDataChanged } from '../lib/dataChanged';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { Alert, App, Button, Card, Collapse, Empty, Flex, Form, Input, InputNumber, Modal, Select, Space, Spin, Switch, Tabs, Tag, Typography } from 'antd';
import { api } from '../api/client';
import type { CardSpendProgressResponse } from '../api/types';
import { Page } from '../components/Layout';
import { cardDisplayLabel } from '../lib/cardDisplay';
import { displayDate } from '../lib/displayDate';
import { formatMoney } from '../lib/money';
import { useResource } from '../lib/useResource';
import { OfferEditor } from './offers/OfferEditor';
import { CommunityOfferMatches, CommunityOfferSettings } from './offers/CommunityOffers';
import { WechatOfferSources } from './offers/WechatOfferSources';
import { WechatSubscriptions } from './offers/WechatSubscriptions';
import { WechatSyncRuns } from './offers/WechatSyncRuns';
import type { WechatRunFilter } from './offers/WechatSyncRuns';
import { OfferRecordEditor } from './offers/OfferPreferences';
import { BenefitCoverage } from './offers/BenefitCoverage';
import { UseNav } from '../nas/UseNav';
import { MonthlyBenefits } from './offers/MonthlyBenefits';
import type { RecordTarget } from './offers/OfferPreferences';
import { discountTypes, paymentChannels } from './offers/types';
import type { CatalogOffer, CommunityOfferLead, OfferCandidate, OfferCard, OfferCatalog, OfferFilters, OfferRecord, OfferRule, OfferSearchResult, OfferSource } from './offers/types';
import './offers/offers.css';

const yuan = (amount: number) => formatMoney(amount, 'CNY');
const paymentOptions = Object.entries(paymentChannels).map(([value, label]) => ({ value, label }));
const businessDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
const statusInfo = {
  ready: { name: '规则匹配', color: 'green' },
  action: { name: '先领取或兑换', color: 'blue' },
  check: { name: '待核对', color: 'gold' },
};
const emptyReasons = {
  merchant: '活动库暂时没有这个商户的可查询活动。',
  date: '已收录这个商户的活动，当前选择的日期没有生效的活动。',
  filters: '当前预算、地点、时间或支付方式与已收录的活动条件不符。',
  card: '已收录这个商户的活动，当前卡片中没有匹配的卡。',
  record: '匹配的活动已使用、余量为零，或你已标记不符合资格。',
};

function detail(rule: OfferRule) {
  const d = rule.discount;
  switch (d.type) {
    case 'fixed': return `立减 ${yuan(d.amount ?? 0)}`;
    case 'percent': return `减免 ${d.rate}%${d.cap ? `，最高 ${yuan(d.cap)}` : ''}`;
    case 'random': return `随机立减${d.min != null ? ` ${yuan(d.min)} 至 ${yuan(d.max ?? 0)}` : `，最高 ${yuan(d.max ?? 0)}`}`;
    case 'points': return `${(d.cost ?? 0).toLocaleString('zh-CN')} ${d.unit}兑 ${yuan(d.amount ?? 0)}${d.purchasePrice ? `，另付 ${yuan(d.purchasePrice)}` : ''}`;
    case 'cashback': return rule.cycle === 'month' ? `返 ${d.rate}%${d.cap ? `，月上限 ${yuan(d.cap)}` : ''}`
      : `次月返现 ${d.rate}%${d.cap ? `，最高 ${yuan(d.cap)}` : ''}`;
    case 'service': return rule.faceValue ? `${rule.cycle === 'month' ? '每月' : ''}权益面值 ${yuan(rule.faceValue)}` : discountTypes.service;
  }
}

function RuleDetails({ rule, verifiedAt }: { rule: OfferRule; verifiedAt: string | null }) {
  const terms = [
    rule.threshold != null && `单笔满 ${yuan(rule.threshold)}`,
    rule.channels.length > 0 && rule.channels.map((id) => paymentChannels[id]).join(' / '),
    rule.startsOn && rule.endsOn ? `${rule.startsOn} 至 ${rule.endsOn}`
      : rule.endsOn ? `截至 ${rule.endsOn}` : rule.startsOn && `${rule.startsOn} 起`,
    rule.requiresRegistration && '需先报名',
    rule.requiresClaim && '需先领券',
    rule.claimAt && `${rule.claimAt} 开抢`,
    rule.totalUses && `每周期 ${rule.totalUses} 次`,
  ].filter(Boolean).join(' · ');
  return <>
    <Typography.Text strong>{detail(rule)}</Typography.Text>
    {terms && <Typography.Text type="secondary">{terms}</Typography.Text>}
    {rule.entry && <Typography.Text>{rule.entry}</Typography.Text>}
    {rule.stacking && <Typography.Text type="secondary">{rule.stacking}</Typography.Text>}
    <Space wrap>
      {rule.sourceUrl && <a href={rule.sourceUrl} target="_blank" rel="noreferrer">查看活动原文</a>}
      {verifiedAt && <Typography.Text type="secondary">核验于 {displayDate(verifiedAt)}</Typography.Text>}
    </Space>
  </>;
}

function CandidateCard({ result, date, first, follow }: {
  result: OfferCandidate; date: string; first: boolean; follow: (target: RecordTarget) => void;
}) {
  const { card, quote, rule, progress } = result;
  const voucher = result.state?.status === 'claimed' && (!result.state.voucherEndsOn || result.state.voucherEndsOn >= date);
  return <Card className={first ? 'offers-candidate offers-first' : 'offers-candidate'} size="small">
    <Flex vertical gap={7}>
      <Flex gap={8} wrap align="center">
        <Typography.Text strong>{result.title}</Typography.Text>
        {first && <Tag color="blue">{result.status === 'ready' ? '首选' : '优先核对'}</Tag>}
        <Tag color={statusInfo[result.status].color}>{statusInfo[result.status].name}</Tag>
        {voucher && <Tag color="cyan">已领券{result.state?.voucherEndsOn ? ` · ${result.state.voucherEndsOn}到期` : ''}</Tag>}
      </Flex>
      <Typography.Text>{cardDisplayLabel(card)}</Typography.Text>
      <RuleDetails rule={rule} verifiedAt={result.verifiedAt} />
      {quote.pay != null && <Typography.Text strong>
        预计实付 {yuan(quote.pay)}{quote.cashback != null ? ` · ${rule.cycle === 'month' ? '本笔按比例估算' : '预计次月返'} ${yuan(quote.cashback)}` : ''}
        {quote.pointCost?.valuePer1000 != null && quote.comparableCost != null && ` · 含兑换估值 ${yuan(quote.comparableCost)}`}
      </Typography.Text>}
      {quote.pointCost && <Typography.Text type="secondary">
        需 {quote.pointCost.cost.toLocaleString('zh-CN')} {quote.pointCost.unit}
        {quote.pointCost.balance != null && ` · 记录余额 ${quote.pointCost.balance.toLocaleString('zh-CN')}`}
      </Typography.Text>}
      {progress && <Typography.Text type="secondary">
        {progress.startsOn} 至 {progress.endsOn} · {progress.remaining == null ? '暂无可计算进度'
          : `还差 ${progress.bankCount != null || progress.estimatedCount != null ? `${progress.remaining} 笔` : yuan(progress.remaining)}`}
      </Typography.Text>}
      {[...result.neededActions, ...result.needsCheck].length > 0 && <Typography.Text type="secondary">
        {[...result.neededActions, ...result.needsCheck].join(' · ')}
      </Typography.Text>}
      <Button size="small" className="offers-track-action" onClick={() => follow({
        offerId: result.offerId, cardId: card.id, title: result.title, cardLabel: cardDisplayLabel(card), state: result.state,
      })}>{result.state?.favorite ? '查看跟踪' : '收藏 / 跟踪'}</Button>
    </Flex>
  </Card>;
}

function FavoriteCardProgress({ offer, card, state, follow }: {
  offer: CatalogOffer; card: OfferCard; state: OfferRecord; follow: (target: RecordTarget) => void;
}) {
  const ruleId = offer.rule.spendRuleId;
  const { data, error } = useResource<CardSpendProgressResponse>(ruleId ? `/api/cards/${card.id}/spend-progress` : null);
  const track = data?.tracks.find(({ rule }) => rule.id === ruleId);
  const period = track?.periods.at(-1);
  return <Flex vertical gap={4}>
    <Flex align="center" justify="space-between" wrap gap={6}>
      <Typography.Text>{cardDisplayLabel(card)}{state.remaining != null && ` · 剩 ${state.remaining} 次`}
        {state.voucherEndsOn && ` · 券至 ${state.voucherEndsOn}`}</Typography.Text>
      <Button size="small" onClick={() => follow({ offerId: offer.id, title: offer.rule.title,
        cardId: card.id, cardLabel: cardDisplayLabel(card), state })}>编辑跟踪</Button>
    </Flex>
    {ruleId && <Typography.Text type="secondary">
      {error ? '暂时无法读取消费进度' : !period ? '暂无可计算进度' : <>
        {period.startsOn} 至 {period.endsOn}
        {track?.rule.ceiling ? ' · 请到用卡查看奖励余量' : period.remaining != null && ` · 还差 ${period.bankCount != null || period.estimatedCount != null
          ? `${period.remaining} 笔` : yuan(period.remaining)}`}
        {period.bankCount == null && period.bankAmount == null && ' · 账单估算'}
      </>}
    </Typography.Text>}
  </Flex>;
}

function OfferHistory({ offer, close }: { offer: CatalogOffer; close: () => void }) {
  const { data, error, loading } = useResource<{ id: number; changedAt: string; snapshot: { rule: OfferRule; review: string } }[]>(
    `/api/offers/${offer.id}/revisions`,
  );
  return <Modal open title={`变更记录 · ${offer.rule.title}`} footer={null} onCancel={close}>
    {error && <Alert type="error" title={error} />}
    {loading && <Spin />}
    {data?.length === 0 && <Empty description="暂无历史修改" />}
    {data && data.length > 0 && <Collapse items={data.map(({ id, changedAt, snapshot }) => ({
      key: id, label: `${displayDate(changedAt, { time: true })} · ${snapshot.rule.title}`,
      children: <Flex vertical gap={6}><RuleDetails rule={snapshot.rule} verifiedAt={null} />
        {snapshot.rule.sourceText && <Typography.Paragraph>{snapshot.rule.sourceText}</Typography.Paragraph>}
      </Flex>,
    }))} />}
  </Modal>;
}

export default function Offers() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const catalog = useResource<OfferCatalog>('/api/offers/catalog');
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab = pathname === '/use' ? 'monthly' : pathname === '/sources'
    ? requested === 'wechat-runs' ? 'wechat-runs' : 'sources'
    : requested && ['monthly', 'sources', 'wechat-runs','benefits','saved','manage','activities'].includes(requested)
      ? requested : 'card-offers';
  const sourcePage = tab === 'sources' || tab === 'wechat-runs';
  const setTab = (key: string) => {
    if (key === 'sources' || key === 'wechat-runs') navigate(key === 'sources' ? '/sources' : '/sources?tab=wechat-runs');
    else if (key === 'monthly') navigate('/use');
    else {
      const next = new URLSearchParams();
      if (!['card-offers', 'search', 'ask'].includes(key)) next.set('tab', key);
      if (offerCard && !sourcePage && key !== 'manage') next.set('cardId', String(offerCard));
      navigate('/offers' + (next.size ? '?' + next : ''));
    }
  };
  const sources = useResource<OfferSource[]>(tab === 'sources' ? '/api/offers/sources' : null);
  const cards = catalog.data?.cards ?? [];
  const library = catalog.data?.offers ?? [];
  const [answer, setAnswer] = useState<OfferSearchResult>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sourceBusy, setSourceBusy] = useState<string>();
  const [editor, setEditor] = useState<{ kind: OfferRule['kind']; offer?: CatalogOffer; merchant?: string; lead?: CommunityOfferLead }>();
  const [record, setRecord] = useState<RecordTarget>();
  const [archive, setArchive] = useState<CatalogOffer>();
  const [history, setHistory] = useState<CatalogOffer>();
  const [articleSource, setArticleSource] = useState<string>();
  const [wechatRunFilter, setWechatRunFilter] = useState<WechatRunFilter>();
  const requestedCard = Number(params.get('cardId'));
  const offerCard = Number.isSafeInteger(requestedCard) && requestedCard > 0 ? requestedCard : undefined;
  const setOfferCard = (id?: number) => {
    const next = new URLSearchParams(params);
    if (id) next.set('cardId', String(id)); else next.delete('cardId');
    setParams(next, { replace: true });
  };

  const [cardSyncBusy, setCardSyncBusy] = useState(false);
  const [selectedTrackCards, setSelectedTrackCards] = useState<Record<number, number>>({});
  const selectedProduct = cards.find(({ id }) => id === offerCard)?.profile.product;
  const today = businessDate.format(new Date());
  const cardOffers = library.flatMap((offer) => {
    const { rule, review, applicableCardIds } = offer;
    if (review === 'archived' || (review === 'ready' && rule.endsOn && rule.endsOn < today)) return [];
    const matchedIds = cards.filter((card) => {
      if (!applicableCardIds.includes(card.id) || (offerCard != null && offerCard !== card.id)) return false;
      if (rule.cardIds.includes(card.id)) return true;
      return review === 'ready' && (rule.bankName || (rule.product && card.profile.product) || (rule.network && card.profile.network));
    }).map((card) => card.id);
    return matchedIds.length ? [{ ...offer, applicableCardIds: matchedIds }] : [];
  });
  const locking = useRef(false);
  const refresh = () => { void catalog.refresh(); };
  useDataChanged(() => Promise.all([catalog.refresh(), sources.refresh()]));
  const lastQuery = useRef<OfferSearchResult['query'] | null>(null);

  async function lookup(values: OfferFilters & { text: string }, byQuestion: boolean) {
    if (locking.current) return;
    locking.current = true;
    setError('');
    setBusy(true);
    setAnswer(undefined);
    const { text, ...rest } = values;
    const raw = { ...rest, cardId: offerCard };
    const filters = Object.fromEntries(Object.entries(raw).filter(([, value]) => value != null && value !== ''));
    try {
      const data = byQuestion
        ? await api.post<OfferSearchResult>('/api/offers/ask', { question: text.trim(), ...filters })
        : await api.get<OfferSearchResult>('/api/offers/search?' + new URLSearchParams({
          merchant: text.trim(), ...Object.fromEntries(Object.entries(filters).map(([key, value]) => [key, String(value)])),
        }));
      if (!data?.query || !Array.isArray(data.results)) throw new Error('未取得查询结果，请稍后重试');
      lastQuery.current = data.query;
      setAnswer(data);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '查询失败'); }
    finally { locking.current = false; setBusy(false); }
  }

  function refreshQuery() {
    refresh();
    if (lastQuery.current) {
      const { merchant, ...filters } = lastQuery.current;
      void lookup({ ...filters, text: merchant }, false);
    }
  }

  async function sourceChange(source: OfferSource, enabled?: boolean) {
    if (sourceBusy) return;
    setSourceBusy(source.key);
    try {
      if (enabled == null) {
        const result = await api.post<{ updated: number }>(`/api/offers/sources/${source.key}/refresh`);
        message.success(result.updated ? `已更新 ${result.updated} 条活动` : '来源没有变化');
        refreshQuery();
      } else await api.put(`/api/offers/sources/${source.key}`, { enabled });
    } catch (reason) { message.error(reason instanceof Error ? reason.message : '活动来源更新失败'); }
    finally { setSourceBusy(undefined); void sources.refresh(); }
  }

  async function syncSelectedCard() {
    if (offerCard == null || cardSyncBusy) return;
    setCardSyncBusy(true);
    try {
      const result = await api.post<{ sources: number; updated: number; failed: string[]; official?: { status: string; message?: string } }>(`/api/offers/cards/${offerCard}/refresh-sources`);
      if (result.official?.status === 'ready' || result.official?.status === 'needs_review') {
        message.success('已同步卡片官网资料，可在卡片设置中查看年费依据');
      } else if (!result.sources) message.info(result.official?.message ?? '这张卡暂无对应的官网来源。可以在编辑卡片中填写卡产品名称。');
      else if (result.failed.length) message.warning(`已更新 ${result.updated} 条。暂时无法读取 ${result.failed.join('、')}`);
      else message.success(result.updated ? `已更新 ${result.updated} 条活动或权益` : '官网资料没有变化');
      refresh();
    } catch (reason) { message.error(reason instanceof Error ? reason.message : '卡片官网资料同步失败'); }
    finally { setCardSyncBusy(false); }
  }

  function libraryCards(items: CatalogOffer[], favorite = false, showCards = false) {
    if (!items.length) return <Empty description={showCards ? '暂无匹配所选卡片的活动或权益' : favorite ? '还没有收藏的活动' : '暂无权益或活动'} />;
    return <div className="offers-results-grid">
      {items.map((offer) => {
        const applicable = cards.filter((card) => offer.applicableCardIds.includes(card.id));
        const selected = applicable.find((card) => card.id === selectedTrackCards[offer.id]) ?? applicable[0];
        const { rule } = offer;
        return <Card key={offer.id} size="small" title={offer.rule.title}
          extra={<Space size={4} wrap>
            {showCards && <Tag>{rule.kind === 'benefit' ? '卡片权益' : '限时活动'}</Tag>}
            {offer.sourceKey?.startsWith('wechat:') && <Tag>公众号</Tag>}
            {offer.sourceKey?.startsWith('community:') && <Tag>{offer.rule.sourceUrl?.includes('xiaohongshu.com')
              ? '小红书' : '什么值得买'}</Tag>}
            {offer.review !== 'ready' && <Tag>{offer.review === 'draft' ? '待核对' : '已归档'}</Tag>}
          </Space>}>
          <Flex vertical gap={8}>
            {showCards && <Space size={[4, 6]} wrap>{applicable.map((card) => {
              const state = offer.records.find((item) => item.cardId === card.id)?.state;
              const missingProfile = !rule.cardIds.includes(card.id) && ((rule.product && !card.profile.product) || (rule.network && !card.profile.network));
              const check = missingProfile ? '核对卡种或卡组织' : state?.eligible === false ? '未达资格'
                : (rule.needsEligibility || rule.spendRuleId) && state?.eligible !== true ? '资格待核对' : '';
              return <Tag key={card.id} color={check ? 'gold' : undefined}>
                {cardDisplayLabel(card)}{check && ` · ${check}`}
              </Tag>;
            })}</Space>}
            {showCards && !offer.sourceKey?.startsWith('card-') && offer.rule.merchants.length > 0 &&
              <Typography.Text type="secondary">{offer.rule.merchants.join('、')}</Typography.Text>}
            <RuleDetails rule={offer.rule} verifiedAt={offer.verifiedAt} />
            {favorite && offer.records.filter(({ state }) => state.favorite).map(({ cardId, state }) => {
              const card = cards.find((item) => item.id === cardId);
              return card && <FavoriteCardProgress key={cardId} offer={offer} card={card} state={state} follow={setRecord} />;
            })}
            {!favorite && <Space wrap>
              <Button size="small" onClick={() => setEditor({ kind: offer.rule.kind, offer })}>编辑</Button>
              <Button size="small" onClick={() => setHistory(offer)}>变更记录</Button>
              {offer.review !== 'archived' && <Button size="small" onClick={() => setArchive(offer)}>归档</Button>}
              {offer.review === 'ready' && selected && <>
                {applicable.length > 1 && <Select size="small" aria-label="选择跟踪卡片" value={selected.id}
                  options={applicable.map((card) => ({ value: card.id, label: cardDisplayLabel(card) }))}
                  onChange={(id) => setSelectedTrackCards((prior) => ({ ...prior, [offer.id]: id }))} />}
                <Button size="small" onClick={() => setRecord({ offerId: offer.id, title: offer.rule.title,
                  cardId: selected.id, cardLabel: cardDisplayLabel(selected),
                  state: offer.records.find((item) => item.cardId === selected.id)?.state })}>收藏 / 跟踪</Button>
              </>}
            </Space>}
          </Flex>
        </Card>;
      })}
    </div>;
  }

  const searchForm = () => <Card className="offers-search-panel">
    <Form<OfferFilters & { text: string }> requiredMark={false} layout="vertical" onFinish={(value) => void lookup(value, value.text.length > 80 || /[？?，,]|怎么|优惠|划算|哪张|想|今晚|今天|明天|预算|去吃|用什么|能省/.test(value.text))}>
      <Form.Item name="text" label="你想买什么或去哪儿消费" rules={[{ required: true, whitespace: true }]}>
        <Input allowClear maxLength={240} placeholder="输入商户名，或问「吃火锅用哪张卡？」" />
      </Form.Item>
      {catalog.data?.ollamaEnabled && <Typography.Text type="secondary">直接输入商户查本地优惠，复杂问句可由本地 AI 识别。</Typography.Text>}
      <Collapse size="small" items={[{ key: 'filters', label: '城市、日期、预算（选填）',
        children: <div className="offers-field-grid">
          <Form.Item name="city" label="城市"><Input maxLength={60} placeholder="如 北京" /></Form.Item>
          <Form.Item name="store" label="门店"><Input maxLength={100} /></Form.Item>
          <Form.Item name="date" label="消费日期"><Input type="date" /></Form.Item>
          <Form.Item name="time" label="消费时间"><Input type="time" /></Form.Item>
          <Form.Item name="budget" label="预算（元）"><InputNumber min={0} max={999_999} precision={2} style={{ width: '100%' }} /></Form.Item>
          <Form.Item name="channel" label="支付方式"><Select allowClear options={paymentOptions} /></Form.Item>
        </div>,
      }]} />
      <Button className="offers-form-feedback" type="primary" htmlType="submit" loading={busy}>查询划算方案</Button>
    </Form>
  </Card>;

  const latestSync = sources.data?.flatMap((item) => item.lastSuccess ? [item.lastSuccess] : []).sort().at(-1);
  const issues = sources.data?.filter((item) => item.error && item.enabled) ?? [];
  const items = [
    { key: 'benefits', label: '我的权益', children: tab === 'benefits' && <Flex vertical gap={12}>
      <Wallet mode="rights" cardId={offerCard} />
      <BenefitCoverage cards={cards} offers={library} today={today} selected={offerCard} onSelect={setOfferCard} onSynced={refresh} />
      {libraryCards(library.filter((item) => item.rule.kind === 'benefit'
        && (offerCard == null || item.applicableCardIds.includes(offerCard))))}
    </Flex> },
    { key: 'card-offers', label: '我的卡优惠', children: <Flex vertical gap={12}>
      <Flex justify="space-between" align="center" wrap gap={8}>
        <Space wrap>
          <Select<number> allowClear value={offerCard} onChange={setOfferCard} style={{ minWidth: 168 }} aria-label="筛选适用卡片"
            placeholder="全部持有卡片" options={cards.map((card) => ({ value: card.id, label: cardDisplayLabel(card) }))} />
          {offerCard != null && <Button loading={cardSyncBusy} onClick={() => void syncSelectedCard()}>同步此卡官网</Button>}
          {selectedProduct && <Button loading={busy} onClick={() => {
            setTab('search'); void lookup({ text: selectedProduct }, false);
          }}>搜索此卡的社区优惠</Button>}
        </Space>
      </Flex>
      {libraryCards(cardOffers.filter((item) => tab !== 'activities' || item.rule.kind === 'activity'), false, true)}
    </Flex> },
    { key: 'saved', label: '已收藏', children: libraryCards(library.filter((item) => item.review === 'ready' && item.records.some((row) => row.state.favorite && (!offerCard || offerCard === row.cardId))), true) },
    { key: 'manage', label: '维护活动', children: <Flex vertical gap={12}>
      {articleSource && <Space wrap>
        <Typography.Text>当前仅显示该公众号文章的活动</Typography.Text>
        <Button size="small" onClick={() => setArticleSource(undefined)}>查看全部活动</Button>
      </Space>}
      {libraryCards(library.filter((item) => !articleSource || item.rule.sourceUrl === articleSource)
        .sort((a, b) => Number(b.review === 'draft') - Number(a.review === 'draft')))}
    </Flex> },
    { key: 'sources', label: '活动来源', children: <Flex vertical gap={12}>
      {tab === 'sources' && <>
        {sources.data && <Flex wrap gap={6} align="center">
          <Typography.Text type="secondary">银行官网 · 已启用 {sources.data.filter((item) => item.enabled).length} 个来源
            {latestSync ? ' · 最近成功 ' + displayDate(latestSync, { time: true }) : ' · 尚未同步'}</Typography.Text>
          {issues.length > 0 && <Tag color="gold">{issues.length} 个异常 · {issues.map((item) => item.name).join('、')}</Tag>}
        </Flex>}
        <WechatSubscriptions onImported={refresh} onHistory={(account, accountId) => {
          setWechatRunFilter({ source: 'weread', account, accountId }); setTab('wechat-runs');
        }} />
        <Collapse items={[{ key: 'werss', label: '外部 WeRSS（可选）', children: <WechatOfferSources onImported={refresh} /> }]} />
        <Collapse key={params.get('section') || 'platforms'} defaultActiveKey={params.get('section') === 'community' ? ['community'] : []} items={[{ key: 'community', label: '小红书和什么值得买', children: <CommunityOfferSettings
          onImported={refresh} showOffers={() => setTab('card-offers')} /> }]} />
      </>}
      <Flex justify="space-between" align="center" wrap gap={6}>
        <Typography.Text strong>银行官网活动来源</Typography.Text>
        <Button size="small" type="link" onClick={() => navigate('/cards')}>管理卡片资料</Button>
      </Flex>
      {sources.error && <Alert type="error" title={sources.error} />}
      {sources.loading && <Spin />}
      {sources.data?.slice().sort((a, b) => Number(!!b.error) - Number(!!a.error)).map((source) => <Card key={source.key} size="small" title={source.name}>
        <Flex vertical gap={8}>
          <Space wrap>
            <Switch checked={source.enabled} disabled={Boolean(sourceBusy)} aria-label={`${source.name}自动同步`}
              onChange={(enabled) => void sourceChange(source, enabled)} />
            <Typography.Text>{source.referenceOnly ? '自动收录官网资料' : '每日同步'}</Typography.Text>
            <Button size="small" loading={sourceBusy === source.key} disabled={Boolean(sourceBusy && sourceBusy !== source.key)}
              onClick={() => void sourceChange(source)}>{source.referenceOnly ? '收录资料' : '立即刷新'}</Button>
            <a href={source.url} target="_blank" rel="noreferrer">官方来源</a>
          </Space>
          <Typography.Text type="secondary">{source.lastSuccess ? `${source.referenceOnly ? '已收录' : '最近同步'} ${displayDate(source.lastSuccess, { time: true })}` : '尚未同步'}</Typography.Text>
          {source.error && <Alert type="warning" title={source.error} />}
        </Flex>
      </Card>)}
    </Flex> },
    { key: 'wechat-runs', label: '公众号同步记录', children: tab === 'wechat-runs' &&
      <WechatSyncRuns initialFilter={wechatRunFilter} onImported={refresh}
        onReview={(url) => { setArticleSource(url); setTab('manage'); }} /> },
  ];

  const feedback = catalog.error && <Alert type="error" title={catalog.error}
    action={<Button size="small" onClick={refresh}>重试</Button>} />;
  if (tab === 'monthly') return <Page title="用卡">
    {feedback}
    <UseNav value={params.get('pane') === 'advice' ? 'advice' : params.get('pane') === 'savings' ? 'savings' : 'progress'} />
    <MonthlyBenefits today={today} offers={library} cards={cards} describe={detail}
      params={params} updateParams={(query) => setParams(query, { replace: query.get('pane') === params.get('pane') })}
      open={(to, cardId, section) => navigate(to, cardId ? {
        state: section === 'product' ? { editProductCard: cardId } : { editSpendCard: cardId },
      } : undefined)}
      showCardOffers={(id) => navigate(id ? '/offers?cardId=' + id : '/offers')} />
  </Page>;
  const manage = tab === 'manage';
  const drafts = library.filter((item) => item.review === 'draft').length;
  const filters = [
    { key: 'card-offers', label: '全部' }, { key: 'benefits', label: '权益' },
    { key: 'activities', label: '活动' }, { key: 'saved', label: '已收藏' },
  ];
  const content = items.find((item) => item.key === (tab === 'activities' ? 'card-offers' : tab))?.children;
  return <Page title={sourcePage ? '活动来源' : manage ? '维护优惠' : '用卡'}>
    {!sourcePage && !manage && <UseNav value="offers" />}
    <Flex className="offers-page" vertical gap={14}>
      {sourcePage ? <Tabs activeKey={tab} items={items.filter((item) => ['sources', 'wechat-runs'].includes(item.key))}
        onChange={(key) => { setWechatRunFilter(undefined); setTab(key); }} /> : <>
        {feedback}
        {manage ? <Space wrap>
          <Button onClick={() => setTab('card-offers')}>返回优惠</Button>
          <Button onClick={() => setEditor({ kind: 'benefit' })}>记录权益</Button>
          <Button onClick={() => setEditor({ kind: 'activity' })}>新增活动</Button>
        </Space> : <>
          {offerCard && (answer || tab === 'saved') && <Flex align="center" wrap gap={6}>
            <Tag>仅看 {cards.filter((card) => card.id === offerCard).map(cardDisplayLabel).join('') || '所选卡片'}</Tag>
            <Button size="small" onClick={() => { setOfferCard(); lastQuery.current = null; setAnswer(undefined); }}>查看全部卡片</Button>
          </Flex>}
          {searchForm()}
          <Flex gap={6} wrap>
            <Button size="small" onClick={() => { setArticleSource(undefined); setTab('manage'); }}>
              {drafts ? '维护优惠 · ' + drafts + ' 待核对' : '维护优惠'}</Button>
            <Button type="link" size="small" onClick={() => setTab('sources')}>活动来源</Button>
            {answer && <Button size="small" onClick={() => { lastQuery.current = null; setAnswer(undefined); setError(''); }}>返回全部优惠</Button>}
          </Flex>
        {error && <Alert type="error" title={error} />}
        {answer && <>
          <Typography.Title level={5} className="offers-results-title">{answer.query.merchant} · {answer.query.date}</Typography.Title>
          {Boolean(answer.syncIssues?.length) && <Alert type="warning"
            title={`${answer.syncIssues!.join('、')}同步失败，仍可查询已收录的活动。`}
            action={<Button size="small" onClick={() => setTab('sources')}>查看来源状态</Button>} />}
          {answer.tiers.length > 0 && <Flex wrap gap={8} aria-label="按消费门槛推荐">
            {answer.tiers.map((tier) => {
              const match = answer.results.find((row) => row.offerId === tier.offerId && row.card.id === tier.cardId);
              return match && <Tag key={tier.amount} color="blue">{tier.amount ? `满 ${yuan(tier.amount)}` : '无门槛'}
                {' · '}{match.title} · {match.card.nickname || match.card.bankName}
                {match.status !== 'ready' ? `（${statusInfo[match.status].name}）` : ''}</Tag>;
            })}
          </Flex>}
          {answer.combinations.map((combo, index) => <Card size="small" key={`${combo.card.id}:${combo.offerIds.join(':')}`}>
            <Flex vertical gap={6}>
              <Typography.Text strong>{answer.prefersCombination && index === 0 ? '首选 · ' : ''}可叠加 · 预计实付 {yuan(combo.pay)}</Typography.Text>
              <Typography.Text>{cardDisplayLabel(combo.card)} · {combo.titles.join(' + ')}</Typography.Text>
              {combo.channels.length > 0 && <Typography.Text type="secondary">{combo.channels.map((item) => paymentChannels[item]).join(' / ')}</Typography.Text>}
            </Flex>
          </Card>)}
          {answer.results.length ? (
            <div className="offers-results-grid">{answer.results.map((result, index) => (
              <CandidateCard key={`${result.offerId}:${result.card.id}`} result={result} date={answer.query.date}
                first={index === 0 && !answer.prefersCombination} follow={setRecord} />
            ))}</div>
          ) : <Empty description={emptyReasons[answer.emptyReason ?? 'merchant']}>
            <Space wrap>
              {drafts > 0 && <Button onClick={() => setTab('manage')}>检查 {drafts} 条待核对草稿</Button>}
              <Button onClick={() => setTab('sources')}>查看活动来源</Button>
              <Button onClick={() => setEditor({ kind: 'activity', merchant: answer.query.merchant })}>录入银行 App 中的活动</Button>
            </Space>
          </Empty>}
          <CommunityOfferMatches merchant={answer.query.merchant} showSources={() => setTab('sources')} onDraft={(lead) => {
            const merchant = cards.some(({ profile }) => profile.product === answer.query.merchant) ? undefined : answer.query.merchant;
            setEditor({ kind: 'activity', merchant, lead });
          }} />
        </>}
        {!answer && !busy && <Tabs activeKey={tab} items={filters}
          onChange={(key) => { setTab(key); setError(''); }} />}
        </>}
        {(manage || (!busy && !answer)) && content}
      </>}
      {editor && <OfferEditor offer={editor.offer} kind={editor.kind} merchant={editor.merchant} lead={editor.lead} cards={cards} library={library} close={() => setEditor(undefined)}
        afterSave={(kind) => {
          refresh(); lastQuery.current = null; setAnswer(undefined); setError('');
          setTab(kind === 'benefit' ? 'benefits' : 'manage');
        }} />}
      {record && <OfferRecordEditor target={record} close={() => setRecord(undefined)} saved={refreshQuery} />}
      {history && <OfferHistory offer={history} close={() => setHistory(undefined)} />}
      {archive && <Modal open title="归档这条活动？" onCancel={() => setArchive(undefined)} onOk={async () => {
        try { await api.post(`/api/offers/${archive.id}/archive`); setArchive(undefined); refreshQuery(); }
        catch (err) { message.error(err instanceof Error ? err.message : '归档失败'); }
      }}>归档后会从搜索结果和提醒中移除，可通过编辑重新启用。</Modal>}
    </Flex>
  </Page>;
}
