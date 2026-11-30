import {createRoot} from 'react-dom/client';
// Fonts are bundled with the app so the interface looks identical offline.
import '@fontsource/plus-jakarta-sans/400.css';
import '@fontsource/plus-jakarta-sans/500.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import App from './App.tsx';
import { ImageSlotsProvider } from './components/ImageSlots';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <ImageSlotsProvider>
    <App />
  </ImageSlotsProvider>,
);
