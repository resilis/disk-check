FROM busybox:1.36
RUN mkdir /www && echo "page-b ok" > /www/index.html
EXPOSE 8080
CMD ["httpd", "-f", "-p", "8080", "-h", "/www"]
