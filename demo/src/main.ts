import { setUpCompress } from './compress-tool';
import { setUpScan } from './scan-tool';
import { setUpSign } from './sign-tool';
import { setUpTabs } from './tabs';

setUpTabs();
setUpCompress();
setUpScan();
setUpSign();

// A file dropped outside a box must not replace the page.
for (const type of ['dragover', 'drop']) window.addEventListener(type, (event) => event.preventDefault());
