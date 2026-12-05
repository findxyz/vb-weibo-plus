package xyz.fz.weibo.client;

import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.TimeUnit;

interface HiddenProcess {

    long pid();

    OutputStream stdin();

    InputStream stdout();

    InputStream stderr();

    boolean isAlive();

    boolean waitFor(long timeout, TimeUnit unit) throws InterruptedException;

    int exitValue();

    void destroyTree();
}
