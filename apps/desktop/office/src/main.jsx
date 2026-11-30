import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import { useOffice, positions } from './store.js';

// debugging handles only outside Pandesh (the plugin's browser page)
if (!window.pandeshOffice) { window.__office = useOffice; window.__positions = positions; }
createRoot(document.getElementById('root')).render(<App />);
