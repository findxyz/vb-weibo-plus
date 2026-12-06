package xyz.fz.weibo.client;

import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

public final class QaCancelToken {

    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private final AtomicReference<Runnable> cancelAction = new AtomicReference<>();

    public boolean isCancelled() {
        return cancelled.get();
    }

    public void onCancel(Runnable action) {
        if (action == null) {
            return;
        }
        cancelAction.set(action);
        if (cancelled.get() && cancelAction.compareAndSet(action, null)) {
            action.run();
        }
    }

    public void cancel() {
        cancelled.set(true);
        Runnable action = cancelAction.getAndSet(null);
        if (action != null) {
            action.run();
        }
    }

    void clearCancelAction() {
        cancelAction.set(null);
    }
}
