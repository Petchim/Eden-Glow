import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { bookItemLink, formatDuration, priceLabel, type MenuItem } from '../../lib/serviceMenu.ts';
import Icon from '../ui/Icon.tsx';
import ServiceThumb from './ServiceThumb.tsx';

/* One treatment in the explorer. Several price options (hair length, size…) are all listed with
   their prices; the chosen one is what "Book Now" pre-selects. */
export default function ServiceItemCard({ item, showCategory = false }: { item: MenuItem; showCategory?: boolean }) {
  const [chosenId, setChosenId] = useState(item.variants[0].id);
  const chosen = item.variants.find((v) => v.id === chosenId) ?? item.variants[0];
  const group = useId();
  const many = item.variants.length > 1;
  const duration = formatDuration(chosen.durationMin);

  return (
    <article className={`smi ${many ? 'smi--options' : ''}`} aria-labelledby={`${group}-name`}>
      <span className="smi-thumb">
        <ServiceThumb src={item.image} fallback={item.categoryImage} sizes="96px" />
      </span>
      <div className="smi-main">
        <div className="smi-head">
          <div className="smi-title">
            {showCategory && <span className="smi-cat">{item.categoryTitle}</span>}
            <h4 className="smi-name" id={`${group}-name`}>{item.name}</h4>
          </div>
          <p className="smi-price">
            {item.priceVaries && <span className="smi-from">Starting from</span>}
            <b>{item.fromPrice === null ? 'Price on consultation' : priceLabel(item.fromPrice, item.fromPriceFrom)}</b>
          </p>
        </div>

        {many && (
          <fieldset className="smi-options">
            <legend className="visually-hidden">Choose an option for {item.name}</legend>
            {item.variants.map((v) => (
              <label key={v.id} className={`smi-opt ${v.id === chosen.id ? 'is-on' : ''}`}>
                <input type="radio" name={group} value={v.id} checked={v.id === chosen.id} onChange={() => setChosenId(v.id)} />
                <span className="smi-opt-label">{v.label}</span>
                <span className="smi-opt-price">{v.price === null ? 'On consultation' : priceLabel(v.price, v.priceFrom)}</span>
              </label>
            ))}
          </fieldset>
        )}

        <div className="smi-foot">
          <span className="smi-meta">
            {duration && (
              <span className="smi-dur">
                <Icon name="clock" size={15} />
                {duration}
              </span>
            )}
            {many && (
              <span className="smi-sel">
                {chosen.label}
                {chosen.price !== null && <> · {priceLabel(chosen.price, chosen.priceFrom)}</>}
              </span>
            )}
          </span>
          <Link className="btn btn--gold btn--sm smi-book" to={bookItemLink(item.categoryTitle, chosen.id)} aria-label={`Book ${chosen.name}`}>
            Book Now
          </Link>
        </div>
      </div>
    </article>
  );
}
