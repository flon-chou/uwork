package com.uwork.server.platform.mail.service;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.math.BigInteger;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.Signature;
import java.security.SignatureException;
import java.security.cert.X509Certificate;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers;
import org.bouncycastle.asn1.x500.X500Name;
import org.bouncycastle.asn1.x509.AlgorithmIdentifier;
import org.bouncycastle.asn1.x509.Extension;
import org.bouncycastle.asn1.x509.GeneralName;
import org.bouncycastle.asn1.x509.GeneralNames;
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter;
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder;
import org.bouncycastle.operator.ContentSigner;

/** 本地脚本化 SMTP 夹具：随机端口、单连接，测试结束自动释放 socket 与线程。 */
public final class SmtpTestServer implements AutoCloseable {

    private enum Mode {
        PLAIN,
        STARTTLS,
        SSL
    }

    private static final String TEST_CERTIFICATE_HOST = "smtp.test.invalid";
    private static final char[] TEST_KEYSTORE_PASSWORD = "local-fixture-only".toCharArray();

    private final ServerSocket server;
    private final Thread thread;
    private final Mode mode;
    private final boolean auth;
    private final boolean rejectRecipient;
    private final SSLContext sslContext;
    private final AtomicReference<Socket> client = new AtomicReference<>();
    private final AtomicInteger mailCommands = new AtomicInteger();
    private final AtomicInteger rcptCommands = new AtomicInteger();
    private final AtomicInteger dataCommands = new AtomicInteger();

    private SmtpTestServer(
            ServerSocket server,
            Mode mode,
            boolean auth,
            boolean rejectRecipient,
            SSLContext sslContext) {
        this.server = server;
        this.mode = mode;
        this.auth = auth;
        this.rejectRecipient = rejectRecipient;
        this.sslContext = sslContext;
        this.thread = new Thread(this::serveOneConnection, "smtp-test-server");
        this.thread.setDaemon(true);
        this.thread.start();
    }

    public static SmtpTestServer noAuth() throws IOException {
        return create(Mode.PLAIN, false, false);
    }

    public static SmtpTestServer auth() throws IOException {
        return create(Mode.PLAIN, true, false);
    }

    public static SmtpTestServer authRejectingRecipient() throws IOException {
        return create(Mode.PLAIN, true, true);
    }

    public static SmtpTestServer startTlsWithMismatchedCertificate() throws IOException {
        return create(Mode.STARTTLS, false, false);
    }

    public static SmtpTestServer sslWithMismatchedCertificate() throws IOException {
        return create(Mode.SSL, false, false);
    }

    public int port() {
        return server.getLocalPort();
    }

    public int mailCommands() {
        return mailCommands.get();
    }

    public int rcptCommands() {
        return rcptCommands.get();
    }

    public int dataCommands() {
        return dataCommands.get();
    }

    private static SmtpTestServer create(Mode mode, boolean auth, boolean rejectRecipient) throws IOException {
        try {
            SSLContext sslContext = mode == Mode.PLAIN ? null : localTlsContext();
            return new SmtpTestServer(
                    new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")),
                    mode,
                    auth,
                    rejectRecipient,
                    sslContext);
        } catch (GeneralSecurityException | IOException e) {
            throw new IOException("无法创建本地 SMTP TLS 夹具证书", e);
        }
    }

    /** 生成仅含本地测试 SAN 的临时自签证书；不读取或生成任何真实凭证。 */
    private static SSLContext localTlsContext() throws GeneralSecurityException, IOException {
        KeyPairGenerator keyPairGenerator = KeyPairGenerator.getInstance("RSA");
        keyPairGenerator.initialize(2048);
        KeyPair keyPair = keyPairGenerator.generateKeyPair();
        X500Name subject = new X500Name("CN=" + TEST_CERTIFICATE_HOST);
        Instant now = Instant.now();
        JcaX509v3CertificateBuilder certificateBuilder = new JcaX509v3CertificateBuilder(
                subject,
                BigInteger.valueOf(System.currentTimeMillis()),
                Date.from(now.minus(1, ChronoUnit.DAYS)),
                Date.from(now.plus(1, ChronoUnit.DAYS)),
                subject,
                keyPair.getPublic());
        certificateBuilder.addExtension(
                Extension.subjectAlternativeName,
                false,
                new GeneralNames(new GeneralName(GeneralName.dNSName, TEST_CERTIFICATE_HOST)));
        X509Certificate certificate = new JcaX509CertificateConverter().getCertificate(
                certificateBuilder.build(localContentSigner(keyPair)));

        KeyStore keyStore = KeyStore.getInstance("PKCS12");
        keyStore.load(null, null);
        keyStore.setKeyEntry(
                "local-smtp",
                keyPair.getPrivate(),
                TEST_KEYSTORE_PASSWORD,
                new java.security.cert.Certificate[] {certificate});
        KeyManagerFactory keyManagerFactory = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        keyManagerFactory.init(keyStore, TEST_KEYSTORE_PASSWORD);
        SSLContext sslContext = SSLContext.getInstance("TLS");
        sslContext.init(keyManagerFactory.getKeyManagers(), null, null);
        return sslContext;
    }

    private static ContentSigner localContentSigner(KeyPair keyPair) throws GeneralSecurityException {
        Signature signature = Signature.getInstance("SHA256withRSA");
        signature.initSign(keyPair.getPrivate());
        return new ContentSigner() {
            private final ByteArrayOutputStream output = new ByteArrayOutputStream();

            @Override
            public AlgorithmIdentifier getAlgorithmIdentifier() {
                return new AlgorithmIdentifier(PKCSObjectIdentifiers.sha256WithRSAEncryption);
            }

            @Override
            public OutputStream getOutputStream() {
                return output;
            }

            @Override
            public byte[] getSignature() {
                try {
                    signature.update(output.toByteArray());
                    return signature.sign();
                } catch (SignatureException e) {
                    throw new IllegalStateException("本地 SMTP 夹具证书签名失败", e);
                }
            }
        };
    }

    private void serveOneConnection() {
        Socket socket = null;
        try {
            socket = server.accept();
            client.set(socket);
            if (mode == Mode.SSL) {
                socket = wrapTls(socket);
                client.set(socket);
            }
            BufferedReader reader = reader(socket);
            BufferedWriter writer = writer(socket);
            writer.write("220 localhost ESMTP SmtpTestServer\r\n");
            writer.flush();
            boolean authenticated = false;
            boolean tlsActive = mode == Mode.SSL;
            String command;
            while ((command = reader.readLine()) != null) {
                String verb = command.split(" ", 2)[0].toUpperCase(Locale.ROOT);
                switch (verb) {
                    case "EHLO", "HELO" -> {
                        writer.write("250-localhost\r\n");
                        if (mode == Mode.STARTTLS && !tlsActive) {
                            writer.write("250-STARTTLS\r\n");
                        }
                        if (auth) {
                            writer.write("250-AUTH LOGIN PLAIN\r\n");
                        }
                        writer.write("250 8BITMIME\r\n");
                    }
                    case "STARTTLS" -> {
                        if (mode != Mode.STARTTLS || tlsActive) {
                            writer.write("454 STARTTLS not available\r\n");
                            break;
                        }
                        writer.write("220 Ready to start TLS\r\n");
                        writer.flush();
                        socket = wrapTls(socket);
                        client.set(socket);
                        reader = reader(socket);
                        writer = writer(socket);
                        tlsActive = true;
                    }
                    case "MAIL" -> {
                        mailCommands.incrementAndGet();
                        writer.write(authenticated
                                ? "250 OK\r\n"
                                : "503 Error: need EHLO and AUTH first !\r\n");
                    }
                    case "RCPT" -> {
                        rcptCommands.incrementAndGet();
                        writer.write(authenticated && !rejectRecipient
                                ? "250 OK\r\n"
                                : authenticated
                                        ? "550 Recipient rejected by local fixture\r\n"
                                        : "503 Error: need EHLO and AUTH first !\r\n");
                    }
                    case "DATA" -> {
                        dataCommands.incrementAndGet();
                        if (!authenticated) {
                            writer.write("503 Error: need EHLO and AUTH first !\r\n");
                            break;
                        }
                        writer.write("354 End data with <CR><LF>.<CR><LF>\r\n");
                        writer.flush();
                        String dataLine;
                        while ((dataLine = reader.readLine()) != null && !".".equals(dataLine)) {
                            // 本地夹具只消费邮件内容，不落盘、不输出正文。
                        }
                        writer.write("250 Message accepted\r\n");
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
            // 关闭夹具、客户端主动断开或本地 TLS 负例握手失败属于正常收尾。
        } finally {
            Socket current = client.getAndSet(null);
            if (current != null) {
                try {
                    current.close();
                } catch (IOException ignored) {
                    // 已关闭无需重复处理。
                }
            }
        }
    }

    private Socket wrapTls(Socket socket) throws IOException {
        SSLSocket tlsSocket =
                (SSLSocket) sslContext.getSocketFactory().createSocket(socket, "127.0.0.1", socket.getPort(), true);
        tlsSocket.setUseClientMode(false);
        tlsSocket.startHandshake();
        return tlsSocket;
    }

    private static BufferedReader reader(Socket socket) throws IOException {
        return new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
    }

    private static BufferedWriter writer(Socket socket) throws IOException {
        return new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8));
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
