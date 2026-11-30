'use strict';
// Substitute only the external search page. The normal HTTP route parses and ranks the result.
const originalFetch = global.fetch;
global.fetch = (url, options) => String(url).startsWith('https://www.bing.com/search?') ?
  Promise.resolve(new Response('<li class="b_algo"><h2><a href="https://example.org/plants">Local plants</a></h2></li>')) :
  originalFetch(url, options);
