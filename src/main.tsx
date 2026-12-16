import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { Launch } from './Welcome';
import './styles.css';
import './styles-liquid.css';
import './saved-account-card.css';
import './we1link.css';
import './appearance.css';
import './themes.css';
import './neumorphic.css';
import './gradient.css';
import './dinosaur.css';
import './welcome.css';
import './select.css';
import './notice-reader.css';

window.addEventListener('pointerdown', () => delete document.documentElement.dataset.keyboard, true);
window.addEventListener('keydown', event => {
  if (['Tab', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) document.documentElement.dataset.keyboard = '';
}, true);

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><Launch>{welcomed => <App welcomed={welcomed} />}</Launch></React.StrictMode>);
