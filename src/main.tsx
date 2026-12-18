import { palette } from './themes/palette.ts';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

for (const [name, color] of Object.entries(palette)) {
  document.documentElement.style.setProperty(`--palette-${name}`, color);
}

createRoot(document.getElementById('root')!).render(<App />);
