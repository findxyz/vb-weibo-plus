package xyz.fz.weibo.controller;

import java.io.IOException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import xyz.fz.weibo.domain.GroupQaStreamEvent;
import xyz.fz.weibo.service.qa.GroupQaStreamSink;

final class GroupQaSseAdapter implements GroupQaStreamSink {

    private final SseEmitter emitter;

    GroupQaSseAdapter(long timeoutMillis) {
        this.emitter = new SseEmitter(timeoutMillis);
    }

    SseEmitter emitter() {
        return emitter;
    }

    void bindTimeout(Runnable onTimeout) {
        if (onTimeout != null) {
            emitter.onTimeout(onTimeout);
        }
    }

    @Override
    public void emit(GroupQaStreamEvent event) {
        try {
            emitter.send(SseEmitter.event().name(event.type()).data(event));
        } catch (IOException | IllegalStateException ignored) {
            return;
        }
    }

    @Override
    public void complete() {
        try {
            emitter.complete();
        } catch (RuntimeException ignored) {
            return;
        }
    }
}
