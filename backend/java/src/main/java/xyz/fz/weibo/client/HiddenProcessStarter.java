package xyz.fz.weibo.client;

import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

@FunctionalInterface
interface HiddenProcessStarter {

    HiddenProcess start(List<String> command, Path workingDirectory, Map<String, String> extraEnv)
            throws IOException;
}
