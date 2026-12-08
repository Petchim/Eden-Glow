import { usePageMeta } from '../hooks/usePageMeta.ts';
import ServicesMenu from '../components/services-menu/ServicesMenu.tsx';
import Why from '../components/home/Why.tsx';
import BookingCta from '../components/home/BookingCta.tsx';

/* /services — the full services menu, opened from "Services" in the top navigation:
   the ten categories, every treatment with its price, duration and options (live from the
   admin), search, category navigation and Book Now into the existing booking form. */
export default function Services() {
  usePageMeta('Services & Prices', 'Haircuts, colour, hair treatments and spa, facials, detan, waxing, lashes and brows, nail extensions, pedicure and manicure — prices, durations and online booking at Eden Glow Studio.');
  return (
    <>
      <ServicesMenu page />
      <Why />
      <BookingCta />
    </>
  );
}
