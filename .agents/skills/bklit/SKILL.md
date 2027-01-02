---
name: bklit
description: Analytics and chart components. Use when the person needs web analytics (cookieless, real-time) or chart components for dashboards. Guidance only: Bklit needs its SDK and backend; Sable cannot host analytics.
---

# Bklit: analytics and chart components

Upstream: https://bklit.com (Open source).

## What makes it unique
- Cookieless, privacy-focused web analytics with WebSocket real-time updates
- Sub-second live tracking, instant session termination on tab close
- Visual funnel builder for conversion optimization
- Geographic insights with city-level precision (ip-api.com)
- Custom events with SDK
- 150+ chart components installed as source via shadcn (area, bar, box plot, candlestick, choropleth, composed, funnel, Gantt, gauge, globe, heatmap, line, live line, pie, profit/loss, radar, radial, ring, sankey, scatter, sparkline, sunburst, treemap, violin, waterfall)
- Charts styled with gradients, patterns, dither fills or WebGL shader reveals
- Self-hostable (Next.js, ClickHouse, Redis, WebSocket server)
- Unlimited data retention on all plans
- Globe chart: 3D globe unrolling to flat map

## Free vs paid
- Open source with self-hosting option
- Cloud plans for managed hosting

## What the person must supply
- Bklit SDK (3 lines of code) + account or self-hosted instance
- Chart components via npx shadcn add @bklit/<name>
- Sable cannot host or run analytics
