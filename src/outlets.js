const NAMES = {
  'apnews.com': 'AP', 'reuters.com': 'Reuters', 'npr.org': 'NPR', 'pbs.org': 'PBS News', 'bbc.com': 'BBC', 'bbc.co.uk': 'BBC',
  'nytimes.com': 'The New York Times', 'washingtonpost.com': 'The Washington Post', 'wsj.com': 'The Wall Street Journal',
  'usatoday.com': 'USA Today', 'latimes.com': 'Los Angeles Times', 'politico.com': 'Politico', 'thehill.com': 'The Hill',
  'axios.com': 'Axios', 'bloomberg.com': 'Bloomberg', 'cnbc.com': 'CNBC', 'cnn.com': 'CNN', 'foxnews.com': 'Fox News',
  'nbcnews.com': 'NBC News', 'cbsnews.com': 'CBS News', 'abcnews.go.com': 'ABC News', 'abcnews.com': 'ABC News',
  'nypost.com': 'New York Post', 'washingtontimes.com': 'The Washington Times', 'nationalreview.com': 'National Review',
  'theguardian.com': 'The Guardian', 'economist.com': 'The Economist', 'forbes.com': 'Forbes', 'time.com': 'Time',
  'newsweek.com': 'Newsweek', 'propublica.org': 'ProPublica', 'theatlantic.com': 'The Atlantic', 'aljazeera.com': 'Al Jazeera',
  'news.yahoo.com': 'Yahoo News', 'yahoo.com': 'Yahoo News', 'justthenews.com': 'Just the News', 'weather.com': 'The Weather Channel',
  'usnews.com': 'U.S. News', 'csmonitor.com': 'The Christian Science Monitor', 'congress.gov': 'Congress.gov',
  'whitehouse.gov': 'The White House', 'supremecourt.gov': 'Supreme Court', 'en.wikipedia.org': 'Wikipedia', 'thedispatch.com': 'The Dispatch',
};

export function siteOf(url) {
  try { return new URL(url).hostname.replace(/^(www|m|amp)\./, ''); } catch { return ''; }
}

export function outletName(url) {
  const host = siteOf(url);
  for (let h = host; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) if (NAMES[h]) return NAMES[h];
  return host;
}
