cmake_minimum_required(VERSION 3.16)
project(hello_cpp)

if(CMAKE_COMPILER_IS_GNUCXX OR CMAKE_CXX_COMPILER_ID MATCHES "Clang")
  add_compile_options(-Wall -Wextra -Wpedantic)
endif()

find_package(ament_cmake REQUIRED)
find_package(rclcpp REQUIRED)
find_package(std_msgs REQUIRED)

add_executable(talker src/talker.cpp)
target_compile_features(talker PUBLIC cxx_std_17)
target_link_libraries(talker rclcpp::rclcpp ${std_msgs_TARGETS})

install(TARGETS talker
  DESTINATION lib/${PROJECT_NAME})

ament_package()
