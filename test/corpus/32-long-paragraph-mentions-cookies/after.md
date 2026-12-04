# How we cut our crawl costs in half

Posted 3 hours ago by Dana Lee

Crawling at scale is mostly about not fetching the same thing twice. In this post we walk through the three changes that halved our bill.

## 1. Conditional requests

We started sending `If-None-Match` and `If-Modified-Since` on every request. About 40% of pages answer 304, which costs almost nothing. See the [caching guide](https://docs.example.com/v1/caching?utm_source=blog&utm_medium=post) for details.

## 2. Smarter scheduling

Pages that never change get checked less often. We back off exponentially after each unchanged fetch, up to once a week.

We also learned a lot from crawling sites with consent walls. Many European sites show a banner that blocks the page until you click accept all cookies, and a naive crawler ends up storing the banner instead of the article. We now dismiss consent dialogs before capturing the page and keep a list of the most common banner layouts, which cut our empty-page rate from 9% to under 1%.

## 3. Deduplication

Many URLs serve the same content. We hash the normalized body and skip storing duplicates.

Subscribe to our newsletter to get posts like this in your inbox. Enter your email below.

## Related articles

- [Five crawling mistakes we made](https://blog.example.com/five-mistakes?ref=related)
- [Rate limits explained](https://blog.example.com/rate-limits?ref=related)

Advertisement: Try CloudHost Pro free for 30 days. Use code SPRING.

Tags: crawling, cost
