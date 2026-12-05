package xyz.fz.weibo.service;

import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

final class GroupQaActiveRun {

    private final long gid;
    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private final AtomicReference<Runnable> cancelAction = new AtomicReference<>();

    GroupQaActiveRun(long gid) {
        this.gid = gid;
    }

    long gid() {
        return gid;
    }

    AtomicBoolean cancelled() {
        return cancelled;
    }

    void bindCancelAction(Runnable action) {
        if (action == null) {
            return;
        }
        cancelAction.set(action);
        if (cancelled.get() && cancelAction.compareAndSet(action, null)) {
            action.run();
        }
    }

    void cancel() {
        cancelled.set(true);
        Runnable action = cancelAction.getAndSet(null);
        if (action != null) {
            action.run();
        }
    }
}
