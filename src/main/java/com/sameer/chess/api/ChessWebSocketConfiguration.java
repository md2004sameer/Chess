package com.sameer.chess.api;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

@Configuration(proxyBeanMethods = false)
@EnableWebSocket
public class ChessWebSocketConfiguration implements WebSocketConfigurer {
    private final ChessRoomHandler rooms;

    public ChessWebSocketConfiguration(ChessRoomHandler rooms) {
        this.rooms = rooms;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(rooms, "/ws/chess");
    }
}
