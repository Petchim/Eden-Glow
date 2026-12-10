import { ABOUT } from '../../data/content.ts';
import { HOME_IMAGES as IMAGES } from '../../data/images.ts';
import Img from '../ui/Img.tsx';
import Leaf from '../ui/Leaf.tsx';
import Reveal from '../ui/Reveal.tsx';
import SectionTitle from '../ui/SectionTitle.tsx';
import Icon from '../ui/Icon.tsx';

export default function About() {
  return (
    <section className="section about" id="about" aria-labelledby="about-title">
      <div className="wrap about-grid">
        <div className="about-art">
          <Reveal variant="curtain" className="about-photo">
            <Img {...IMAGES.about} sizes="(max-width: 900px) 90vw, 44vw" />
          </Reveal>
          <span className="about-frame" aria-hidden="true" />
          <Leaf className="about-leaf" stroke={0.8} />
        </div>
        <div className="about-copy">
          <SectionTitle eyebrow={ABOUT.eyebrow} lines={[ABOUT.title[0], `*${ABOUT.title[1]}*`]} id="about-title" />
          <Reveal delay={120}>
            {ABOUT.paragraphs.map((p) => (
              <p className="lede about-p" key={p.slice(0, 20)}>{p}</p>
            ))}
            {ABOUT.note && <p className="about-note">{ABOUT.note}</p>}
            <a className="tlink about-link" href="#services"><span>Explore our services</span><Icon name="arrow" /></a>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
