package com.uwork.server.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/**
 * prod 密钥种子防回填：仓库 dev 种子已入库视为已泄露，prod profile 下任一键等于种子、
 * 或签名私钥缺省（将随机生成致签名不可验证）即拒启。dev/test 不受影响；
 * master-key 缺值由消费方占位符 fail-fast 承担，本类只拦「配了但配成已知/空种子」。
 */
@Component
@Profile("prod")
public class ProdKeySeedGuard {

    static final String DEV_MASTER_KEY = "cEctvwGLXtPnMQ2sJh3Nq1bF0yTaWzDeRkVmQ9HgLmQ=";
    static final String DEV_SIGNING_KEY = "MC4CAQAwBQYDK2VwBCIEIG1Wmts2AdFmVnknLqMQXy34EAZXyyrvTCT3inkSKl+4";

    public ProdKeySeedGuard(
            @Value("${uwork.gateway.master-key:}") String masterKey,
            @Value("${uwork.artifacts.signing-key:}") String signingKey) {
        if (DEV_MASTER_KEY.equals(masterKey) || DEV_SIGNING_KEY.equals(signingKey)) {
            throw new IllegalStateException(
                    "prod 检测到仓库 dev 种子密钥（已入库视为已泄露），须替换为经 env 注入的全新密钥");
        }
        if (signingKey.isBlank()) {
            throw new IllegalStateException(
                    "prod 必须显式注入 uwork.artifacts.signing-key（缺省将随机生成，签名不可验证）");
        }
    }
}
