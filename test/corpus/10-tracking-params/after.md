# How we cut our crawl costs in half

Posted 3 hours ago by Dana Lee

Crawling at scale is mostly about not fetching the same thing twice. In this post we walk through the three changes that halved our bill.

## 1. Conditional requests

We started sending `If-None-Match` and `If-Modified-Since` on every request. About 40% of pages answer 304, which costs almost nothing. See the [caching guide](https://docs.example.com/v1/caching?utm_source=newsletter&utm_campaign=may&fbclid=IwAR3xYz) for details.

## 2. Smarter scheduling

Pages that never change get checked less often. We back off exponentially after each unchanged fetch, up to once a week.

## 3. Deduplication

Many URLs serve the same content. We hash the normalized body and skip storing duplicates.

Subscribe to our newsletter to get posts like this in your inbox. Enter your email below.

## Related articles

- [Five crawling mistakes we made](https://blog.example.com/five-mistakes?ref=sidebar)
- [Rate limits explained](https://blog.example.com/rate-limits?ref=sidebar)

Advertisement: Try CloudHost Pro free for 30 days. Use code SPRING.

Tags: crawling, cost
