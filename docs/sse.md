# SSE

`socket.io` 已换成 SSE（Server-Sent Events）：通知推送是单向的，不需要全双工。

接口：`GET /p1/notify/events`，需要 `Accept: text/event-stream`，登录态由普通的 `Auth` preHandler 处理，权限与 `GET /p1/notify` 一致（`read:notify`）。

```ts
interface NotifyEvent {
  count: number;
}

const source = new EventSource('/p1/notify/events');

source.addEventListener('notify', (ev) => {
  const { count } = JSON.parse(ev.data) as NotifyEvent;
  console.log(count);
});
```

- 连接建立后立即发送一次当前的未读数。
- 之后**只有在用户的通知计数改变的时候**才会发送 `notify` 事件，没有定时心跳（`@fastify/sse` 自己会发 keep-alive 注释行）。
- 断线重连由浏览器的 `EventSource` 自动处理。
- 同一个用户可以有多个连接，每个连接独立订阅，连接关闭时取消对应订阅。

在 <https://next.bgm.tv/demo> 页面可以看到示例。
