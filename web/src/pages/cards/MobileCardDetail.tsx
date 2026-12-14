import { useEffect, useRef, type ReactNode } from 'react';
import type { CardRow } from '../../api/types';
import { MobileFlow } from '../../components/MobilePrimitives';
import CardBillSection from '../../components/CardBillSection';
import { cardGroupTitle } from '../../lib/business-cards';

export default function MobileCardDetail({ cards, main, focusCardId, reloadKey, renderCard, onBack, onChanged }: {
  cards: CardRow[]; main: CardRow; focusCardId: number | null; reloadKey: number;
  renderCard: (card: CardRow) => ReactNode; onBack: () => void; onChanged: () => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const viewport = track.current;
    if (!viewport) return;
    const item = viewport.querySelector<HTMLElement>('[data-card-id="' + (focusCardId ?? main.id) + '"]');
    if (item) viewport.scrollLeft = item.offsetLeft - (viewport.clientWidth - item.offsetWidth) / 2;
  }, [focusCardId, main.id]);
  return <MobileFlow title={cardGroupTitle(main.bankName, cards)} onBack={onBack} className="mobile-card-detail">
    <div className="mobile-card-detail-carousel" data-card-flow="inline" ref={track}>
      {cards.map(card => <div key={card.id} data-card-id={card.id} className="mobile-card-detail-slide">{renderCard(card)}</div>)}
    </div>
    <CardBillSection cardIds={cards.map(card => card.id)} revision={reloadKey} onChanged={onChanged} />
  </MobileFlow>;
}
