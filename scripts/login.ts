import { loginLink, options } from '../src/server/options.ts';
import { loadSettings } from '../src/server/settings.ts';
import { Store } from '../src/store/store.ts';

const { folder, port } = options();
const store = new Store(folder, loadSettings());
console.log(loginLink(store, port));
store.close();
