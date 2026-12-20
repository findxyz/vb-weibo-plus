package xyz.fz.weibo.client;

import java.io.InputStream;
import java.io.OutputStream;

interface HiddenProcess {

    long pid();

    OutputStream stdin();

    InputStream stdout();

    InputStream stderr();

    boolean isAlive();

    void destroyTree();
}
