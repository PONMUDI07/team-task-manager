// metrics.mjs: counters in the Prometheus text format, served at /metrics. A monitoring tool (or you, with curl)
// can read how many requests, errors and tokens there have been since the app started.

export function createMetrics(version, started = Date.now()) {
  const requests = new Map();
  let durationSum = 0;
  let durationCount = 0;
  let issued = 0;
  let called = 0;
  return {
    request(method, route, status, seconds) {
      const key = `${method} ${route} ${status}`;
      requests.set(key, (requests.get(key) || 0) + 1);
      durationSum += seconds;
      durationCount += 1;
    },
    tokenIssued() {
      issued += 1;
    },
    tokenCalled() {
      called += 1;
    },
    render(waiting) {
      const lines = [
        '# HELP canteen_http_requests_total HTTP requests by method, route and status code.',
        '# TYPE canteen_http_requests_total counter',
      ];
      const keys = [...requests.keys()].sort();
      for (const key of keys) {
        const [method, route, status] = key.split(' ');
        lines.push(`canteen_http_requests_total{method="${method}",route="${route}",status="${status}"} ${requests.get(key)}`);
      }
      lines.push(
        '# HELP canteen_http_request_duration_seconds Time spent answering requests.',
        '# TYPE canteen_http_request_duration_seconds summary',
        `canteen_http_request_duration_seconds_sum ${durationSum.toFixed(6)}`,
        `canteen_http_request_duration_seconds_count ${durationCount}`,
        '# HELP canteen_tokens_issued_total Tokens issued since the app started.',
        '# TYPE canteen_tokens_issued_total counter',
        `canteen_tokens_issued_total ${issued}`,
        '# HELP canteen_tokens_called_total Tokens called by staff since the app started.',
        '# TYPE canteen_tokens_called_total counter',
        `canteen_tokens_called_total ${called}`,
        '# HELP canteen_queue_waiting Tokens waiting right now.',
        '# TYPE canteen_queue_waiting gauge',
        `canteen_queue_waiting ${waiting}`,
        '# HELP canteen_uptime_seconds Seconds since the app started.',
        '# TYPE canteen_uptime_seconds gauge',
        `canteen_uptime_seconds ${Math.round((Date.now() - started) / 1000)}`,
        '# HELP canteen_app_info The version that is running (the value is always 1).',
        '# TYPE canteen_app_info gauge',
        `canteen_app_info{version="${version}"} 1`,
      );
      return `${lines.join('\n')}\n`;
    },
  };
}
