import {useEffect, useRef, useState, type CSSProperties, type MouseEvent} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowRight, Atom, BarChart3, BrainCircuit, Braces, Check, ChevronRight,
  Cloud, CloudSun, CodeXml, Database, GitBranch, Github, Heart, House,
  Languages, Layers, Menu, Package, Server, ShieldCheck, ShieldAlert,
  Sparkles, Truck, Workflow, X,
} from 'lucide-react';
import Snowfall from '../components/Snowfall';
import {Logo, useAuth} from '../auth/AuthApp';

const navigation = [['home', 'Home'], ['features', 'Features'], ['how-it-works', 'How It Works'], ['technology', 'Technology']] as const;
const platformFeatures = [
  {title: 'Weather Insights', description: 'Track local forecasts for each shelter.', icon: CloudSun, color: 'blue'},
  {title: 'Shelter Risk', description: 'See which shelters need help first.', icon: ShieldAlert, color: 'orange'},
  {title: 'Smart Allocation', description: 'Match available supplies to shortages.', icon: Layers, color: 'purple'},
  {title: 'Delivery Tracking', description: 'Follow each pickup through to receipt.', icon: Truck, color: 'teal'},
];
const steps = [
  {title: 'Donate', description: 'Donors contribute winter essentials.', icon: Heart},
  {title: 'Analyse', description: 'AI evaluates weather, vulnerability and demand.', icon: BrainCircuit},
  {title: 'Allocate', description: 'NGOs review intelligent resource recommendations.', icon: Layers},
  {title: 'Deliver', description: 'Volunteers coordinate relief deliveries.', icon: Truck},
];
const intelligence = [
  {title: 'Explainable risk scoring', description: 'Understand the weather and vulnerability factors behind a shelter’s assessed risk.', icon: ShieldCheck, accent: '#A8D8FF'},
  {title: 'Weather-aware demand estimation', description: 'Connect cold-weather forecasts with shelter needs to plan winter essentials.', icon: CloudSun, accent: '#7DD3FC'},
  {title: 'Smart resource allocation', description: 'Review recommendations that match available resources to unmet shelter demand.', icon: Layers, accent: '#C4B5FD'},
  {title: 'Eight what-if simulations', description: 'Explore different relief scenarios before making operational decisions.', icon: BarChart3, accent: '#5EEAD4'},
  {title: 'Emergency reallocation', description: 'Assess how resources could be redirected when urgent needs change.', icon: GitBranch, accent: '#FDBA74'},
  {title: 'English, Hindi and Hinglish assistant', description: 'Ask relief-planning questions in the language your team is comfortable with.', icon: Languages, accent: '#F9A8D4'},
];
const technologies = [
  {name: 'React', description: 'Responsive workspaces for every relief role.', icon: Atom, status: 'Implemented locally', kind: 'local'},
  {name: 'TypeScript', description: 'Typed interfaces and shared API contracts.', icon: Braces, status: 'Implemented locally', kind: 'local'},
  {name: 'Node.js', description: 'APIs connecting people, supplies and deliveries.', icon: Server, status: 'Implemented locally', kind: 'local'},
  {name: 'Python', description: 'Explainable relief-planning intelligence.', icon: CodeXml, status: 'Implemented locally', kind: 'local'},
  {name: 'FastAPI', description: 'The service behind weather, risk and planning.', icon: Workflow, status: 'Implemented locally', kind: 'local'},
  {name: 'DynamoDB Local', description: 'Local storage for relief operations.', icon: Database, status: 'Implemented locally', kind: 'local'},
  {name: 'AWS Lambda architecture', description: 'Serverless architecture prepared for cloud deployment.', icon: Cloud, status: 'Cloud foundation · undeployed', kind: 'foundation'},
  {name: 'AWS SAM', description: 'Infrastructure templates and local development tooling.', icon: Layers, status: 'Cloud foundation · undeployed', kind: 'foundation'},
  {name: 'Amazon Cognito', description: 'Identity integration foundation; current access uses local demo roles.', icon: ShieldCheck, status: 'Integration foundation', kind: 'foundation'},
  {name: 'Optional Amazon Bedrock', description: 'Optional generative AI integration, disabled in the local setup.', icon: Sparkles, status: 'Optional · not enabled', kind: 'optional'},
];

/** Original illustration connecting weather, supplies and deliveries to a shelter. */
function IntelligenceIllustration({selected}: {selected: number}) {
  const item = intelligence[selected];
  const Icon = item.icon;
  return <figure className="lp-ai-visual" style={{'--ai-accent': item.accent} as CSSProperties}>
    <div className="lp-ai-visual-label"><span/> CONNECTED WINTER RELIEF</div>
    <div className="lp-ai-drawing" aria-hidden="true">
      <svg viewBox="0 0 420 300" fill="none">
        <defs>
          <radialGradient id="relief-glow"><stop stopColor={item.accent} stopOpacity=".2"/><stop offset="1" stopColor={item.accent} stopOpacity="0"/></radialGradient>
          <linearGradient id="relief-path"><stop stopColor={item.accent} stopOpacity=".15"/><stop offset=".5" stopColor={item.accent}/><stop offset="1" stopColor={item.accent} stopOpacity=".15"/></linearGradient>
        </defs>
        <circle cx="210" cy="150" r="145" fill="url(#relief-glow)"/>
        <circle cx="210" cy="150" r="108" stroke={item.accent} strokeOpacity=".12" strokeDasharray="4 8"/>
        <circle cx="210" cy="150" r="72" stroke={item.accent} strokeOpacity=".2"/>
        <path d="M73 77C145 77 128 150 175 150M245 150C297 150 275 77 347 77M73 232C145 232 128 150 175 150M245 150C297 150 275 232 347 232" stroke="url(#relief-path)" strokeWidth="2" strokeDasharray="5 5"/>
        <path d="M15 270L75 222L125 255L169 219L225 257L285 217L340 252L405 220V300H15Z" fill="#A8D8FF" fillOpacity=".035"/>
        <rect x="167" y="109" width="86" height="84" rx="22" fill="#173450" stroke={item.accent} strokeOpacity=".65"/>
        <path d="M187 145L210 127L233 145V174H187V145Z" fill="#A8D8FF" fillOpacity=".12" stroke={item.accent} strokeWidth="2" strokeLinejoin="round"/>
        <path d="M204 174V155H216V174" fill="#F97316" fillOpacity=".8"/>
        <path d="M192 145H198M222 145H228" stroke={item.accent} strokeWidth="3" strokeLinecap="round"/>
        {[{x: 73, y: 77}, {x: 347, y: 77}, {x: 73, y: 232}, {x: 347, y: 232}].map(({x, y}, i) => <rect key={i} x={x - 25} y={y - 25} width="50" height="50" rx="14" fill="#142E48" stroke={item.accent} strokeOpacity=".3"/>)}
      </svg>
      <CloudSun className="lp-diagram-icon weather" size={25}/><Package className="lp-diagram-icon supplies" size={25}/>
      <Heart className="lp-diagram-icon donation" size={25}/><Truck className="lp-diagram-icon delivery" size={25}/>
    </div>
    <figcaption aria-live="polite" aria-atomic="true"><span className="lp-ai-selected-icon"><Icon size={21}/></span><div><h3>{item.title}</h3><p>{item.description}</p></div></figcaption>
    <div className="lp-ai-visual-footer"><House size={14}/> People at the centre. Intelligence in support.</div>
  </figure>;
}

export default function LandingPage() {
  const {user, permissions} = useAuth();
  const destination = user ? '/' : '/login';
  const aiDestination = user ? (permissions.includes('shelters:manage') || permissions.includes('shelters:read:assigned') ? '/ai' : '/') : '/login';
  const root = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeSection, setActiveSection] = useState('home');
  const [selectedAI, setSelectedAI] = useState(0);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const targets = element.querySelectorAll<HTMLElement>('[data-reveal]');
    const reveal = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {entry.target.classList.add('is-visible'); reveal.unobserve(entry.target);}
    }, {threshold: 0.08});
    if (!motion.matches) for (const target of targets) {target.dataset.revealReady = 'true'; reveal.observe(target);}
    const showAll = () => {if (motion.matches) {targets.forEach(target => target.classList.add('is-visible')); reveal.disconnect();}};
    motion.addEventListener('change', showAll);
    const sections = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) setActiveSection(entry.target.id);
    }, {rootMargin: '-15% 0px -65% 0px'});
    for (const [id] of navigation) {const section = element.querySelector('#' + id); if (section) sections.observe(section);}
    const desktop = window.matchMedia('(min-width: 901px)');
    const closeOnDesktop = () => {if (desktop.matches) setMenuOpen(false);};
    desktop.addEventListener('change', closeOnDesktop);
    window.scrollTo({top: 0, behavior: 'instant'});
    return () => {reveal.disconnect(); sections.disconnect(); motion.removeEventListener('change', showAll); desktop.removeEventListener('change', closeOnDesktop);};
  }, []);

  function goToSection(event: MouseEvent<HTMLAnchorElement>, id: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setMenuOpen(false);
    setActiveSection(id);
    const section = document.getElementById(id);
    section?.scrollIntoView({behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
    section?.focus({preventScroll: true});
  }

  return <div className="winter-ui wi-landing" ref={root}>
    <a className="lp-skip" href="#/landing" onClick={event => goToSection(event, 'home')}>Skip to content</a>
    <header className="lp-header" onKeyDown={event => {if (event.key === 'Escape' && menuOpen) {setMenuOpen(false); menuButton.current?.focus();}}}>
      <div className="lp-header-inner">
        <a href="#/landing" aria-label="WarmGrid AI home" onClick={event => goToSection(event, 'home')}><Logo/></a>
        <button ref={menuButton} className="lp-menu-toggle" aria-label={menuOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={menuOpen} aria-controls="landing-navigation" onClick={() => setMenuOpen(open => !open)}>{menuOpen ? <X size={23}/> : <Menu size={23}/>}</button>
        <nav id="landing-navigation" className={'lp-nav' + (menuOpen ? ' is-open' : '')} aria-label="Main navigation">
          {navigation.map(([id, title]) => <a key={id} href="#/landing" aria-current={activeSection === id ? 'location' : undefined} onClick={event => goToSection(event, id)}>{title}</a>)}
          <Link className="lp-button lp-button-small" to={destination}>Open Dashboard <ArrowRight size={16}/></Link>
        </nav>
      </div>
    </header>
    <main>
      <section id="home" tabIndex={-1} className="wi-landing-hero" aria-labelledby="landing-title">
        <Snowfall/>
        <div className="lp-container lp-hero-content"><div className="lp-hero-copy">
          <span className="lp-hero-eyebrow"><span/> WINTER INTELLIGENCE. HUMAN IMPACT.</span>
          <h1 id="landing-title"><span>Predict the Cold.</span><em>Deliver the Warmth.</em></h1>
          <p>Help shelters plan for cold nights, match donations to shortages and coordinate blanket deliveries.</p>
          <div className="lp-hero-actions"><Link className="lp-button" to={destination}>Explore Platform <ArrowRight size={18}/></Link><a className="lp-button lp-button-outline" href="#/landing" onClick={event => goToSection(event, 'how-it-works')}>How It Works <ChevronRight size={18}/></a></div>
          <div className="lp-hero-note"><ShieldCheck size={15}/> Thoughtful planning. Connected communities.</div>
        </div></div>
      </section>
      <section id="features" tabIndex={-1} className="lp-section lp-container" aria-labelledby="features-title">
        <div className="lp-section-heading" data-reveal><span className="lp-eyebrow">ONE CONNECTED PLATFORM</span><h2 id="features-title">From forecast to delivery</h2><p>Bring every part of winter relief into focus, so your team can act with confidence.</p></div>
        <div className="lp-feature-grid">{platformFeatures.map(({title, description, icon: Icon, color}) => <article className="lp-feature-card" key={title} data-reveal><span className={'lp-feature-icon ' + color}><Icon size={25}/></span><h3>{title}</h3><p>{description}</p></article>)}</div>
      </section>
      <section id="how-it-works" tabIndex={-1} className="lp-section lp-workflow" aria-labelledby="workflow-title"><div className="lp-container">
        <div className="lp-section-heading" data-reveal><span className="lp-eyebrow">A LITTLE COORDINATION. A LOT MORE CARE.</span><h2 id="workflow-title">Four steps. One shared purpose.</h2><p>Turn generosity into a clear plan, then follow it all the way to the shelter.</p></div>
        <ol className="lp-timeline">{steps.map(({title, description, icon: Icon}, index) => <li key={title} data-reveal><div className="lp-step-icon"><Icon size={25}/><span>0{index + 1}</span></div><h3>{title}</h3><p>{description}</p></li>)}</ol>
      </div></section>
      <section id="intelligence" tabIndex={-1} className="lp-section lp-intelligence" aria-labelledby="intelligence-title"><div className="lp-container">
        <div className="lp-section-heading" data-reveal><span className="lp-eyebrow">INTELLIGENCE WITH COMPASSION</span><h2 id="intelligence-title">Better insight. More thoughtful relief.</h2><p>Explainable tools support your team’s decisions, while people stay in control.</p></div>
        <div className="lp-ai-layout" data-reveal><IntelligenceIllustration selected={selectedAI}/><div className="lp-ai-options" role="group" aria-label="Explore AI capabilities">{intelligence.map(({title, icon: Icon}, index) => <button type="button" key={title} className={'lp-ai-card' + (selectedAI === index ? ' selected' : '')} aria-pressed={selectedAI === index} onClick={() => setSelectedAI(index)}><Icon size={22}/><span>{title}</span><ChevronRight size={16}/></button>)}</div></div>
        <div className="lp-section-action" data-reveal><Link className="lp-button" to={aiDestination}>Explore AI Features <ArrowRight size={18}/></Link><span>Recommendations inform decisions. Your team makes them.</span></div>
      </div></section>
      <section id="technology" tabIndex={-1} className="lp-section lp-container" aria-labelledby="technology-title">
        <div className="lp-section-heading" data-reveal><span className="lp-eyebrow">BUILT WITH PURPOSE</span><h2 id="technology-title">Technology behind WarmGrid AI</h2><p>A working local platform, with a foundation for future cloud deployment.</p></div>
        <div className="lp-tech-legend" data-reveal><span><Check size={14}/> Implemented locally</span><span><Cloud size={14}/> Cloud foundations are undeployed</span><span><Sparkles size={14}/> Bedrock is optional</span></div>
        <div className="lp-tech-grid">{technologies.map(({name, description, icon: Icon, status, kind}) => <article className="lp-tech-card" key={name} data-reveal><Icon size={25}/><h3>{name}</h3><p>{description}</p><span className={'lp-tech-status ' + kind}>{status}</span></article>)}</div>
      </section>
      <section className="lp-final-section lp-container" aria-labelledby="final-title"><div className="lp-final-card" data-reveal><span className="lp-final-icon"><Heart size={29}/></span><h2 id="final-title">A warmer winter starts<br/>with better coordination.</h2><p>Bring your community’s care together in one connected workspace.</p><Link className="lp-button" to={destination}>Explore WarmGrid AI <ArrowRight size={18}/></Link></div></section>
    </main>
    <footer className="lp-footer">
      <div className="lp-container lp-footer-top"><div className="lp-footer-brand"><Logo/><p>Predict the Cold. Deliver the Warmth.</p></div><nav aria-label="Footer navigation">{navigation.map(([id, title]) => <a href="#/landing" key={id} onClick={event => goToSection(event, id)}>{title}</a>)}<Link to={destination}>Open Dashboard</Link></nav></div>
      <div className="lp-container lp-footer-bottom"><span>WarmGrid AI <span aria-hidden="true">·</span> Winter Hacks 2026</span><a href="https://github.com/amparkhi21/WarmGrid_AI" target="_blank" rel="noopener noreferrer"><Github size={17}/> GitHub repository <ArrowRight size={14}/></a></div>
    </footer>
  </div>;
}
