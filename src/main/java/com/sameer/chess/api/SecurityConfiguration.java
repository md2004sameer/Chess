package com.sameer.chess.api;

import jakarta.servlet.DispatcherType;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.core.oidc.user.OidcUser;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.web.context.NullSecurityContextRepository;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.csrf.CsrfException;
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter.ReferrerPolicy;

@Configuration(proxyBeanMethods = false)
class SecurityConfiguration {
    @Bean
    PasswordEncoder passwords() {
        return new BCryptPasswordEncoder(11);
    }

    // Run the shared limiter once inside the security filter chain.
    @Bean
    FilterRegistrationBean<TrafficLimits> trafficRegistration(TrafficLimits limits) {
        var registration = new FilterRegistrationBean<>(limits);
        registration.setEnabled(false);
        return registration;
    }

    @Bean
    SecurityFilterChain security(HttpSecurity http, TrafficLimits limits, LoginTokens tokens, AccountService accounts,
                                 ObjectProvider<ClientRegistrationRepository> clients) {
        if (clients.getIfAvailable() != null) {
            http.oauth2Login(oauth -> oauth.loginPage("/")
                    .successHandler((request, response, auth) -> {
                        if (auth instanceof OAuth2AuthenticationToken oauthToken &&
                                oauthToken.getAuthorizedClientRegistrationId().equals("google") &&
                                auth.getPrincipal() instanceof OidcUser user && Boolean.TRUE.equals(user.getEmailVerified())) {
                            try {
                                AccountController.bind(request, response, accounts.google(user.getSubject(), user.getEmail()));
                                response.sendRedirect(request.getContextPath() + "/");
                                return;
                            } catch (AccountProblem ignored) { }
                        }
                        response.sendRedirect(request.getContextPath() + "/#google-error");
                    })
                    .failureUrl("/#google-error"));
        }
        return http
                .cors(Customizer.withDefaults())
                .securityContext(context -> context.securityContextRepository(new NullSecurityContextRepository()))
                .csrf(csrf -> csrf
                        .ignoringRequestMatchers("/api/v1/auth/login", "/api/v1/auth/register", "/api/v1/auth/signup",
                                "/api/v1/auth/verify-email", "/api/v1/auth/resend-verification",
                                "/api/v1/auth/forgot-password", "/api/v1/auth/reset-password", "/api/v1/auth/refresh")
                        .ignoringRequestMatchers(request -> request.getHeader("Authorization") != null
                                && request.getHeader("Authorization").startsWith("Bearer ")))
                .addFilterBefore(limits, UsernamePasswordAuthenticationFilter.class)
                .addFilterBefore(new LoginFilter(tokens), UsernamePasswordAuthenticationFilter.class)
                .requestCache(cache -> cache.disable())
                .headers(headers -> headers
                        .referrerPolicy(policy -> policy.policy(ReferrerPolicy.SAME_ORIGIN))
                        .contentSecurityPolicy(policy -> policy.policyDirectives(
                                "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; "
                                + "img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")))
                .authorizeHttpRequests(rules -> rules
                        .dispatcherTypeMatchers(DispatcherType.ERROR).permitAll()
                        .requestMatchers("/api/games/recent", "/api/computer/recent").authenticated()
                        .requestMatchers("/api/games", "/api/games/**", "/api/computer", "/api/computer/**").permitAll()
                        .requestMatchers(HttpMethod.GET, "/api/auth/session").permitAll()
                        .requestMatchers(HttpMethod.POST, "/api/auth/register", "/api/auth/login", "/api/auth/logout").permitAll()
                        .requestMatchers("/api/v1/auth/logout", "/api/v1/users/me", "/api/v1/users/me/**").authenticated()
                        .requestMatchers(HttpMethod.POST, "/api/v1/auth/*").permitAll()
                        .requestMatchers("/api/v1/games/**", "/api/v1/users/*/head-to-head").authenticated()
                        .requestMatchers(HttpMethod.GET, "/api/v1/users", "/api/v1/users/**").permitAll()
                        .requestMatchers("/api/v1/users/**").authenticated()
                        .requestMatchers("/api/**").denyAll()
                        .requestMatchers(HttpMethod.GET, "/**").permitAll()
                        .requestMatchers(HttpMethod.HEAD, "/**").permitAll()
                        .anyRequest().denyAll())
                .logout(logout -> logout.disable())
                .exceptionHandling(errors -> errors
                        .authenticationEntryPoint((request, response, error) ->
                                reject(response, 401, "SIGN_IN_REQUIRED", "Sign in to continue."))
                        .accessDeniedHandler((request, response, error) -> {
                            if (error instanceof CsrfException) {
                                reject(response, 403, "CSRF_INVALID", "Refresh your session and try again.");
                            } else {
                                reject(response, 403, "ACCESS_DENIED", "Access denied.");
                            }
                        }))
                .build();
    }

    static void reject(HttpServletResponse response, int status, String code, String message) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        response.getWriter().printf("{\"code\":\"%s\",\"message\":\"%s\"}", code, message);
    }
}
