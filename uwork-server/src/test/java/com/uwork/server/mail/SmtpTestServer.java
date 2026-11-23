package com.uwork.server.mail;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/** 本地脚本化 SMTP 夹具：随机端口、单连接，测试结束自动释放 socket 与线程。 */
public final class SmtpTestServer implements AutoCloseable {

    private final ServerSocket server;
    private final Thread thread;
    private final boolean auth;
    private final AtomicReference<Socket> client = new AtomicReference<>();
    private final AtomicInteger mailCommands = new AtomicInteger();

    private SmtpTestServer(ServerSocket server, boolean auth) {
        this.server = server;
        this.auth = auth;
        this.thread = new Thread(() -> serveOneConnection(), "smtp-test-server");
        this.thread.setDaemon(true);
        this.thread.start();
    }

    public static SmtpTestServer noAuth() throws IOException {
        return create(false);
    }

    public static SmtpTestServer auth() throws IOException {
        return create(true);
    }

    public int port() {
        return server.getLocalPort();
    }

    public int mailCommands() {
        return mailCommands.get();
    }

    private static SmtpTestServer create(boolean auth) throws IOException {
        return new SmtpTestServer(
                new ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1")), auth);
    }

    private void serveOneConnection() {
        try (Socket socket = server.accept()) {
            client.set(socket);
            BufferedReader reader =
                    new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
            BufferedWriter writer =
                    new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8));
            writer.write("220 localhost ESMTP SmtpTestServer\r\n");
            writer.flush();
            boolean authenticated = false;
            String command;
            while ((command = reader.readLine()) != null) {
                String verb = command.split(" ", 2)[0].toUpperCase(java.util.Locale.ROOT);
                switch (verb) {
                    case "EHLO", "HELO" -> {
                        writer.write("250-localhost\r\n");
                        if (auth) {
                            writer.write("250-AUTH LOGIN PLAIN\r\n");
                        }
                        writer.write("250 8BITMIME\r\n");
                    }
                    case "MAIL" -> {
                        mailCommands.incrementAndGet();
                        writer.write(authenticated
                                ? "250 OK\r\n"
                                : "503 Error: need EHLO and AUTH first !\r\n");
                    }
                    case "AUTH" -> {
                        if (!auth) {
                            writer.write("503 AUTH not advertised\r\n");
                        } else if (command.regionMatches(true, 0, "AUTH LOGIN", 0, 10)) {
                            writer.write("334 VXNlcm5hbWU6\r\n");
                            writer.flush();
                            reader.readLine();
                            writer.write("334 UGFzc3dvcmQ6\r\n");
                            writer.flush();
                            reader.readLine();
                            authenticated = true;
                            writer.write("235 2.7.0 Authentication successful\r\n");
                        } else if (command.regionMatches(true, 0, "AUTH PLAIN", 0, 10)) {
                            authenticated = true;
                            writer.write("235 2.7.0 Authentication successful\r\n");
                        } else {
                            writer.write("504 Unrecognized authentication type\r\n");
                        }
                    }
                    case "NOOP", "RSET" -> writer.write("250 OK\r\n");
                    case "QUIT" -> {
                        writer.write("221 Bye\r\n");
                        writer.flush();
                        return;
                    }
                    default -> writer.write("500 Unrecognized command\r\n");
                }
                writer.flush();
            }
        } catch (IOException ignored) {
            // 关闭夹具或客户端主动断开属于正常收尾。
        } finally {
            Socket socket = client.getAndSet(null);
            if (socket != null) {
                try {
                    socket.close();
                } catch (IOException ignored) {
                    // 已关闭无需重复处理。
                }
            }
        }
    }

    @Override
    public void close() throws IOException {
        server.close();
        Socket socket = client.get();
        if (socket != null) {
            socket.close();
        }
        try {
            thread.join(2_000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("SMTP 夹具线程未能及时停止", e);
        }
        if (thread.isAlive()) {
            throw new IOException("SMTP 夹具线程未能停止");
        }
    }
}
