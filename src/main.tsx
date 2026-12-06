import { createRoot } from 'react-dom/client';
import Home from '../app/page';
import '../app/globals.css';

const root = document.getElementById('root');
if (!root) throw new Error('Spirit Crash root is missing');
// Do not replay initial effects: the audio engine and MIDI session are singletons per mount.
createRoot(root).render(<Home />);
